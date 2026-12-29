#!/usr/bin/env python3
"""
reposicion/cashflow_sync.py — datos reales de MercadoPago para el Cashflow del panel de control.

Por cada cuenta MercadoPago (la de Pret a Home y la de Casa Laván, las mismas credenciales que ML):
- Pide el "reporte de dinero liberado" (/v1/account/release_report): cada movimiento de la cuenta con el
  saldo disponible después de él. De ahí salen las liberaciones por día y categoría (cf_liberaciones), las
  salidas individuales (cf_mp_egresos) y el saldo al cierre de cada día (cf_saldos, fuente 'mp_reporte').
  El reporte trae días completos en hora de Argentina; el día de hoy queda parcial y se pisa en la próxima corrida.
- Lo agendado para liberar (/v1/payments/search por money_release_date futura) → cf_liberaciones_pendientes.
Y de Tiendanube, los cobros por medio de pago (cf_tn_medios): lo pagado con Mercado Pago ya entra en la cuenta
MP, así el Cashflow no lo cuenta dos veces en el estimado de Tienda Nube. Pago Nube no tiene API pública: sus cobros
se calculan desde las órdenes (sync_pagonube_estimado) hasta que se importa su reporte desde el Cashflow.

MercadoPago a veces entrega el reporte horas después de pedido. Por eso cada corrida mira primero si llegó alguno de
los pedidos anteriores (aplicar_reporte_tardio), y cada cuenta sigue desde su último día cargado: unos días sin
reporte no dejan un hueco.

Uso: python3 -m reposicion.cashflow_sync            (últimos 3 días, o desde el último cargado si es anterior)
     python3 -m reposicion.cashflow_sync --desde 2026-05-01   (carga histórica, un reporte por mes)
"""

import argparse
import csv
import io
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

import requests

from reposicion import core, db

MP = "https://api.mercadopago.com"
AR = timezone(timedelta(hours=-3))
CUENTAS = {"ml_pret": "mp_pret", "ml_lavan": "mp_lavan"}
TIENDAS = {"tn_pret": "pret", "tn_lavan": "lavan"}


def _hoy():
    return datetime.now(AR).date()


def _num(s):
    return float(s) if s not in (None, "") else 0.0


# ── Reporte de dinero liberado ─────────────────────────────────────────────

def _pedir_reporte(token, desde, hasta):
    """Pide el reporte de [desde, hasta] (días de Argentina) y espera a que esté listo. Devuelve el CSV."""
    H = {"Authorization": f"Bearer {token}"}
    begin = datetime.combine(desde, datetime.min.time(), AR).astimezone(timezone.utc)
    end = min(datetime.combine(hasta, datetime.max.time(), AR), datetime.now(AR) - timedelta(minutes=5)).astimezone(timezone.utc)
    pedido = datetime.now(timezone.utc)
    cerrado = hasta < _hoy()
    fin_dia = datetime.combine(hasta, datetime.max.time(), AR).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    begin_iso = begin.strftime("%Y-%m-%dT%H:%M:%SZ")

    def pedir():
        nonlocal begin_iso
        for intento in range(3):
            # Si el pedido corta por tiempo, MercadoPago igual puede haber creado el reporte: la búsqueda de abajo lo encuentra.
            try:
                r = requests.post(f"{MP}/v1/account/release_report", headers=H, timeout=120, json={
                    "begin_date": begin_iso, "end_date": end.strftime("%Y-%m-%dT%H:%M:%SZ")})
            except requests.exceptions.RequestException:
                return
            if r.status_code in (200, 201, 202):
                begin_iso = r.json().get("begin_date") or begin_iso
                return
            if intento == 2:
                raise RuntimeError(f"No se pudo pedir el reporte: {r.status_code} {r.text[:300]}")
            time.sleep(20)

    pedir()
    for intento in range(80):
        time.sleep(15)
        if intento in (20, 40):                         # a veces MercadoPago no genera el pedido: se pide de nuevo
            pedir()
        try:                                            # MercadoPago a veces corta la conexión: se reintenta
            lista = requests.get(f"{MP}/v1/account/release_report/list", headers=H, timeout=60)
            if lista.status_code != 200:
                continue
            # Un tramo ya cerrado no cambia: sirve cualquier reporte del MISMO período (inicio y fin) generado después
            # de que terminó. Solo el inicio no alcanza: el 26/10 tomó uno del 1 al 2/10 y borró el resto del tramo.
            # (date_created viene en UTC aunque diga -04:00, por eso se compara contra UTC.)
            creado = lambda x: datetime.fromisoformat(x["date_created"][:19]).replace(tzinfo=timezone.utc)
            candidatos = [x for x in lista.json() if x.get("begin_date") == begin_iso and (
                creado(x) >= pedido - timedelta(minutes=2)
                or (cerrado and x.get("end_date") == fin_dia
                    and datetime.fromisoformat(x["end_date"].replace("Z", "+00:00")) < creado(x)))]
            if not candidatos:
                continue
            archivo = max(candidatos, key=lambda x: x["date_created"])["file_name"]
            d = requests.get(f"{MP}/v1/account/release_report/{archivo}", headers=H, timeout=180)
            if d.status_code == 200 and d.text.startswith("DATE"):
                return d.text
        except requests.exceptions.RequestException:
            continue
    raise RuntimeError(f"El reporte {desde}→{hasta} no estuvo listo a tiempo")


def _descripcion_pago(token, source_id):
    if not source_id.isdigit():
        return "Transferencia o pago desde la cuenta"
    j = core.ml_get(f"{MP}/v1/payments/{source_id}", token)
    return (j or {}).get("description") or "Pago desde la cuenta"


def _categoria(fila, token, cache):
    """Clasifica un movimiento del reporte. None = fila sin efecto en el saldo (marcadores de retiro)."""
    desc, unidad = fila["DESCRIPTION"], fila["BUSINESS_UNIT"]
    if "payout_" in desc:                               # pre_payout_X / post_payout_X: marcadores, no mueven saldo
        return None, None
    if desc in ("payout", "reserve_for_payout"):
        return "retiros", None
    if desc == "reserve_for_debt_payment":
        return "deudas_ml", "Factura de Mercado Libre (cobro automático del saldo)"
    ml = unidad == "Mercado Libre"
    bruto = _num(fila["GROSS_AMOUNT"])
    if desc == "payment" and not ml and bruto != 0:     # bruto 0 = impuesto sobre una venta, va con las ventas
        if _num(fila["NET_DEBIT_AMOUNT"]) > 0:
            sid = fila["SOURCE_ID"]
            # Los cobros de la factura de ML (publicidad, Full, cargos no retenidos en la venta) tienen ids tipo
            # "000gyvb1xq": son los payment_id de /billing/integration/.../payment/details (verificado 26/10/2026).
            if sid.startswith("000") and not sid.isdigit():
                return "deudas_ml", "Factura de Mercado Libre (cobro automático del saldo)"
            if sid not in cache:
                cache[sid] = _descripcion_pago(token, sid)
            texto = cache[sid]
            credito = any(x in texto.lower() for x in ("mercado crédito", "mercado credito"))
            return ("credito" if credito else "pagos_mp"), texto
        return "otros_cobros", None
    if desc in ("asset_management", "cashback"):
        return "otros_cobros", None
    return "ventas_ml", None


def procesar_reporte(texto, cuenta, token):
    """CSV del reporte → (filas cf_liberaciones, filas cf_mp_egresos, filas cf_saldos). Verifica que el saldo cierre."""
    agg = defaultdict(lambda: [0.0, 0.0, 0])
    egresos, saldos, cache = {}, {}, {}
    saldo = None
    for f in csv.DictReader(io.StringIO(texto), delimiter=";"):
        if not f["DATE"]:                               # fila de totales
            continue
        cr, db_, bal = _num(f["NET_CREDIT_AMOUNT"]), _num(f["NET_DEBIT_AMOUNT"]), _num(f["BALANCE_AMOUNT"])
        dia = f["DATE"][:10]                            # el reporte viene en hora de Argentina (GMT-03)
        if saldo is None:                               # primera fila: saldo inicial
            saldo = bal
            continue
        cat, texto_eg = _categoria(f, token, cache)
        if cat is None:
            continue
        if abs(saldo + cr - db_ - bal) > 0.01:
            raise RuntimeError(f"El saldo no cierra en {cuenta} {f['DATE']} {f['DESCRIPTION']}: {saldo}+{cr}-{db_}≠{bal}")
        saldo = bal
        a = agg[(dia, cat)]
        a[0] += cr; a[1] += db_; a[2] += 1
        saldos[dia] = (bal, f["DATE"])
        if cat in ("credito", "pagos_mp", "deudas_ml"):
            mov = f"{f['SOURCE_ID'] or 'sin-id'}|{dia}"           # las reservas de deuda van y vienen: neto por pago y día
            e = egresos.setdefault(mov, {"cuenta": cuenta, "movimiento": mov, "fecha": dia, "categoria": cat,
                                         "monto": 0.0, "descripcion": texto_eg})
            e["monto"] = round(e["monto"] + db_ - cr, 2)
    ahora = datetime.now(timezone.utc).isoformat()
    lib = [{"fecha": d, "cuenta": cuenta, "categoria": c, "credito": round(v[0], 2), "debito": round(v[1], 2),
            "cantidad": v[2], "actualizado_at": ahora} for (d, c), v in agg.items()]
    sal = [{"fecha": d, "cuenta": cuenta, "saldo": round(b, 2), "fuente": "mp_reporte", "hora": h,
            "creado_por": None, "actualizado_at": ahora} for d, (b, h) in saldos.items()]
    egr = [dict(e, actualizado_at=ahora) for e in egresos.values() if abs(e["monto"]) >= 0.5]
    return lib, egr, sal


def _instante(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _ultimo_cargado(config, cuenta):
    """(día, momento) del último movimiento cargado desde un reporte, o (None, None)."""
    f = db.select_una(config, "cf_saldos", {"select": "fecha,hora", "cuenta": f"eq.{cuenta}", "fuente": "eq.mp_reporte",
                                            "order": "fecha.desc"})
    if not f or not f.get("hora"):
        return None, None
    return date.fromisoformat(f["fecha"]), _instante(f["hora"])


def reportes_tardios(lista, dia, momento):
    """Reportes de la lista que pueden servir para seguir desde lo cargado, del más nuevo al más viejo:
    [(primer día, archivo)]. Tienen que arrancar a las 00:00 de Argentina de un día ya cargado (si no, quedaría un
    hueco) y haberse generado después de lo último cargado. Hasta dónde llegan de verdad se mira en el archivo:
    MercadoPago anota como fin el cierre del día aunque ese día no haya terminado."""
    res = []
    for x in lista:
        try:
            ini, fin = _instante(x["begin_date"]).astimezone(AR), _instante(x["end_date"])
            creado = datetime.fromisoformat(x["date_created"][:19]).replace(tzinfo=timezone.utc)   # viene en UTC
            archivo = x["file_name"]
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        if archivo and (ini.hour, ini.minute, ini.second) == (0, 0, 0) and ini.date() <= dia and momento < min(fin, creado):
            res.append((creado, ini.date(), archivo))
    return [(a, archivo) for _, a, archivo in sorted(res, reverse=True)]


def _ultimo_movimiento(texto):
    """Momento del último movimiento del CSV, o None."""
    fechas = [l.split(";", 1)[0] for l in texto.splitlines()[1:]]
    return max((_instante(f) for f in fechas if f), default=None)


def _aplicar(config, cfg, cuenta, token, texto, a, b):
    """Reemplaza lo cargado de [a, b] por lo que trae el reporte."""
    lib, egr, sal = procesar_reporte(texto, cuenta, token)
    # Antes de borrar el tramo: el reporte tiene que arrancar el primer día y no pasarse del último.
    lineas = texto.splitlines()
    if len(lineas) < 2 or lineas[1][:10] != a.isoformat() or any(f["fecha"] > b.isoformat() for f in lib):
        raise RuntimeError(f"El reporte {a}→{b} no cubre ese período, no se toca nada")
    # Se reemplaza el tramo entero: si cambia la clasificación, no quedan filas viejas de otra categoría.
    rango = {"cuenta": f"eq.{cuenta}", "and": f"(fecha.gte.{a},fecha.lte.{b})"}
    db.delete(config, "cf_liberaciones", rango)
    db.delete(config, "cf_mp_egresos", rango)
    db.upsert(config, "cf_liberaciones", lib, "fecha,cuenta,categoria")
    db.upsert(config, "cf_mp_egresos", egr, "cuenta,movimiento")
    db.upsert(config, "cf_saldos", sal, "fecha,cuenta")
    core.tnlog(f"  ✓ {cfg['label']} {a}→{b}: {len(lib)} filas, {len(egr)} egresos")


def aplicar_reporte_tardio(config, cfg, cuenta, token):
    """Carga el reporte más nuevo que MercadoPago haya entregado tarde. Devuelve (primer día, fin), o None."""
    dia, momento = _ultimo_cargado(config, cuenta)
    if not dia:
        return None
    H = {"Authorization": f"Bearer {token}"}
    try:
        r = requests.get(f"{MP}/v1/account/release_report/list", headers=H, timeout=60)
        lista = r.json() if r.status_code == 200 else []
    except (requests.exceptions.RequestException, ValueError):
        return None
    candidatos = reportes_tardios(lista, dia, momento)
    core.tnlog(f"  {cfg['label']}: cargado hasta {dia}; {len(lista)} reportes en MercadoPago, {len(candidatos)} más nuevos")
    for a, archivo in candidatos[:5]:
        try:
            d = requests.get(f"{MP}/v1/account/release_report/{archivo}", headers=H, timeout=180)
        except requests.exceptions.RequestException:
            continue
        if d.status_code != 200 or not d.text.startswith("DATE"):
            continue
        fin = _ultimo_movimiento(d.text)
        if not fin or fin <= momento:                   # no agrega nada: pisaría un día completo con uno parcial
            continue
        b = fin.astimezone(AR).date()
        try:                                            # un error de la base no se tapa: corta y sale en el aviso
            _aplicar(config, cfg, cuenta, token, d.text, a, b)
        except RuntimeError as e:
            core.tnlog(f"  ⚠ {cfg['label']} reporte tardío {a}→{b}: {e}")
            continue
        core.tnlog(f"  ✓ {cfg['label']}: se usó un reporte que había llegado tarde, hasta {fin.astimezone(AR):%Y-%m-%d %H:%M}")
        return a, fin
    return None


def sync_reportes(config, key, desde, hasta):
    cfg = config["channels"][key]
    cuenta = CUENTAS[key]
    token = core.ml_ensure_token(key, cfg)
    ultimo, _ = _ultimo_cargado(config, cuenta)
    if ultimo:
        desde = min(desde, ultimo)                      # el último día pudo quedar parcial: se vuelve a pedir
    tardio = aplicar_reporte_tardio(config, cfg, cuenta, token)
    # Tramos de a un mes como máximo (la cuenta de Pret mueve ~1.500 filas por día).
    tramos, d = [], desde
    while d <= hasta:
        fin = min(hasta, (d.replace(day=1) + timedelta(days=32)).replace(day=1) - timedelta(days=1))
        tramos.append((d, fin)); d = fin + timedelta(days=1)
    errores = []
    for a, b in tramos:
        try:
            texto = _pedir_reporte(token, a, b)
            _aplicar(config, cfg, cuenta, token, texto, a, b)
        except RuntimeError as e:                       # un mes que falla no frena los siguientes; se reintenta mañana
            # Mientras se esperaba este pudo llegar uno anterior. Si lo cargado llega a menos de un día, no es una falla.
            if b == hasta:
                tardio = aplicar_reporte_tardio(config, cfg, cuenta, token) or tardio
                if tardio and tardio[0] <= a and datetime.now(timezone.utc) - tardio[1] < timedelta(hours=24):
                    core.tnlog(f"  {cfg['label']}: el reporte de hoy no llegó ({e}); queda lo del reporte anterior")
                    continue
            errores.append(str(e))
            core.tnlog(f"  ⚠ {cfg['label']} {a}→{b}: {e}")
    if errores:
        raise RuntimeError("; ".join(errores))


# ── Liberaciones pendientes ────────────────────────────────────────────────

def sync_pendientes(config, key):
    cfg = config["channels"][key]
    cuenta = CUENTAS[key]
    token = core.ml_ensure_token(key, cfg)
    suma = defaultdict(lambda: [0.0, 0])
    vistos = set()
    inicio = datetime.now(AR)
    # De a 7 días para no pasar el límite de offset de la búsqueda.
    for semana in range(0, 70, 7):
        a, b = inicio + timedelta(days=semana), inicio + timedelta(days=semana + 7)
        offset = 0
        while True:
            data = core.ml_get(f"{MP}/v1/payments/search", token, params={
                "range": "money_release_date", "begin_date": a.isoformat(timespec="milliseconds"),
                "end_date": b.isoformat(timespec="milliseconds"), "status": "approved",
                "sort": "money_release_date", "criteria": "asc", "limit": 100, "offset": offset})
            if data is None:
                raise RuntimeError(f"Falló la búsqueda de pagos pendientes de {cfg['label']}")
            for p in data.get("results", []):
                if p["id"] in vistos or p.get("money_release_status") == "released":
                    continue
                vistos.add(p["id"])
                dia = datetime.fromisoformat(p["money_release_date"]).astimezone(AR).date().isoformat()
                s = suma[dia]
                s[0] += (p.get("transaction_details") or {}).get("net_received_amount") or 0
                s[1] += 1
            offset += 100
            if offset >= data["paging"]["total"] or not data.get("results"):
                break
            if offset >= 10000:
                raise RuntimeError(f"Demasiados pagos pendientes en una semana para {cfg['label']}")
            time.sleep(0.2)
    ahora = datetime.now(timezone.utc).isoformat()
    filas = [{"fecha": d, "cuenta": cuenta, "monto": round(v[0], 2), "cantidad": v[1], "actualizado_at": ahora}
             for d, v in sorted(suma.items())]
    db.delete(config, "cf_liberaciones_pendientes", {"cuenta": f"eq.{cuenta}"})
    db.insert(config, "cf_liberaciones_pendientes", filas)
    core.tnlog(f"  ✓ {cfg['label']}: ${sum(f['monto'] for f in filas):,.2f} pendientes de liberar en {len(vistos)} pagos")


# ── Tienda Nube por medio de pago ──────────────────────────────────────────

def _tn_ordenes(cfg, desde):
    """Órdenes de Tienda Nube creadas desde una semana antes de `desde` (una orden se puede pagar días después)."""
    base = f"https://api.tiendanube.com/v1/{cfg['store_id']}"
    ordenes, page = [], 1
    while True:
        for intento in range(3):
            r = requests.get(f"{base}/orders", headers=core.tn_headers(cfg), timeout=60, params={
                "per_page": 200, "page": page, "created_at_min": (desde - timedelta(days=7)).isoformat(),
                "fields": "id,number,status,payment_status,paid_at,gateway,total,payment_details"})
            if r.status_code == 200 or r.status_code == 404:
                break
            time.sleep(5)
        if r.status_code == 404:                        # TN devuelve 404 cuando la página ya no tiene órdenes
            break
        r.raise_for_status()
        lote = r.json()
        ordenes.extend(lote)
        if len(lote) < 200:
            break
        page += 1
        time.sleep(0.5)
    return ordenes


def _pagada_el(o):
    """Día (Argentina) en que se pagó la orden, o None si no cuenta como cobrada."""
    if o.get("status") == "cancelled" or o.get("payment_status") not in ("paid", "authorized", "partially_refunded") or not o.get("paid_at"):
        return None
    return datetime.fromisoformat(o["paid_at"].replace("+0000", "+00:00")).astimezone(AR)


def sync_tn_medios(config, key, desde, ordenes):
    cfg = config["channels"][key]
    suma = defaultdict(lambda: [0.0, 0])
    for o in ordenes:
        pagada = _pagada_el(o)
        if not pagada or pagada.date() < desde:
            continue
        s = suma[(pagada.date().isoformat(), o.get("gateway") or "otro")]
        s[0] += _num(o.get("total")); s[1] += 1
    ahora = datetime.now(timezone.utc).isoformat()
    filas = [{"fecha": d, "tienda": TIENDAS[key], "medio": m, "total": round(v[0], 2), "cantidad": v[1],
              "actualizado_at": ahora} for (d, m), v in suma.items()]
    db.upsert(config, "cf_tn_medios", filas, "fecha,tienda,medio")
    core.tnlog(f"  ✓ {cfg['label']}: {sum(v[1] for v in suma.values())} órdenes pagas desde {desde}")


# ── Pago Nube calculado desde las órdenes ──────────────────────────────────
# Pago Nube no tiene API, pero cobra con reglas fijas (medido 26/10/2026 sobre 4.213 ventas): la misma tasa para todas
# las ventas de cada medio de pago, un costo fijo por cantidad de cuotas, retenciones de 0,2–1,2 % según la provincia,
# y la plata queda disponible al día siguiente en transferencias y a los 7 días con tarjeta. Cada orden pagada con
# Pago Nube se estima con el descuento (1 − neto/monto) que tuvieron las ventas del mismo medio y cuotas en el último
# reporte importado; cuando se importa un reporte que trae esa venta, el Cashflow usa la fila real y no la estimada.

MEDIO_PN = {"credit_card": "Tarjeta de crédito", "debit_card": "Tarjeta de débito", "wire_transfer": "Transferencia"}
DIAS_PN = {"Transferencia": 1}                          # el resto (tarjetas): 7


def _mediana(v):
    v = sorted(v)
    return v[len(v) // 2] if v else None


def descuentos_pagonube(importadas):
    """Descuento típico por tienda, medio y cuotas, de las ventas reales de los últimos 45 días del último reporte."""
    por = defaultdict(list)
    ultima = {}
    for r in importadas:
        ultima[r["tienda"]] = max(ultima.get(r["tienda"], ""), r["fecha_creacion"])
    for r in importadas:
        monto, neto = _num(r["monto_venta"]), _num(r["neto"])
        if monto <= 0 or r["fecha_creacion"] < (datetime.fromisoformat(ultima[r["tienda"]]) - timedelta(days=45)).isoformat():
            continue
        d = 1 - neto / monto
        por[(r["tienda"], r["medio"], r["cuotas"])].append(d)
        por[(r["tienda"], r["medio"], None)].append(d)
    return {k: _mediana(v) for k, v in por.items()}


def _descuento(desc, tienda, medio, cuotas):
    otra = "lavan" if tienda == "pret" else "pret"
    for k in ((tienda, medio, cuotas), (otra, medio, cuotas), (tienda, medio, None), (otra, medio, None)):
        if desc.get(k) is not None:
            return desc[k]
    return None


def estimar_pagonube(tienda, ordenes, desde, desc, ya_importadas):
    """Filas estimadas de cf_pagonube_movimientos para las órdenes pagadas con Pago Nube desde `desde`."""
    filas, sin_tasa = [], 0
    for o in ordenes:
        pagada = _pagada_el(o)
        if o.get("gateway") != "pago-nube" or not pagada or pagada.date() < desde or str(o.get("number")) in ya_importadas:
            continue
        if o.get("payment_status") == "refunded":
            continue
        pd = o.get("payment_details") or {}
        medio = MEDIO_PN.get(pd.get("method"))
        cuotas = int(pd.get("installments") or 1) if medio == "Tarjeta de crédito" else 1
        d = _descuento(desc, tienda, medio, cuotas) if medio else None
        if d is None:
            sin_tasa += 1
            continue
        monto = _num(o.get("total"))
        creada = pagada.replace(tzinfo=None, microsecond=0)
        filas.append({"tienda": tienda, "clave": f"estimado|{o['number']}", "descripcion": "Venta", "numero_venta": str(o["number"]),
                      "medio": medio, "cuotas": cuotas, "fecha_creacion": creada.isoformat(),
                      "fecha_disponible": (creada + timedelta(days=DIAS_PN.get(medio, 7))).isoformat(),
                      "monto_venta": round(monto, 2), "neto": round(monto * (1 - d), 2), "estimado": True,
                      "importado_por": None, "importado_at": datetime.now(timezone.utc).isoformat()})
    return filas, sin_tasa


def sync_pagonube_estimado(config, key, desde, ordenes):
    cfg = config["channels"][key]
    tienda = TIENDAS[key]
    importadas = db.select(config, "cf_pagonube_movimientos", {
        "select": "tienda,numero_venta,medio,cuotas,fecha_creacion,monto_venta,neto",
        "estimado": "eq.false", "descripcion": "eq.Venta", "order": "tienda,clave"})
    desc = descuentos_pagonube([r for r in importadas if r["cuotas"] is not None])
    ya = {r["numero_venta"] for r in importadas if r["tienda"] == tienda}
    filas, sin_tasa = estimar_pagonube(tienda, ordenes, desde, desc, ya)
    # Se rehacen las estimadas del período: una orden cancelada o devuelta desde la corrida anterior desaparece.
    db.delete(config, "cf_pagonube_movimientos", {"tienda": f"eq.{tienda}", "estimado": "eq.true",
                                                   "fecha_creacion": f"gte.{desde.isoformat()}"})
    db.insert(config, "cf_pagonube_movimientos", filas)
    core.tnlog(f"  ✓ {cfg['label']}: {len(filas)} cobros de Pago Nube calculados desde {desde}"
               + (f" ({sin_tasa} sin tasa conocida, sin calcular)" if sin_tasa else ""))


def ver_reportes(config, key):
    """Muestra los últimos reportes que tiene MercadoPago (solo fechas y estados: el registro es público). No guarda."""
    cfg = config["channels"][key]
    token = core.ml_ensure_token(key, cfg)
    r = requests.get(f"{MP}/v1/account/release_report/list", headers={"Authorization": f"Bearer {token}"}, timeout=60)
    lista = r.json() if r.status_code == 200 else []
    core.tnlog(f"  {cfg['label']}: respuesta {r.status_code}, {len(lista)} reportes; campos: {sorted(lista[0]) if lista else '-'}")
    for x in sorted(lista, key=lambda x: str(x.get("date_created")), reverse=True)[:8]:
        core.tnlog("    " + " · ".join(f"{c}={x.get(c)}" for c in (
            "date_created", "begin_date", "end_date", "status", "created_from", "sub_type", "format"))
            + f" · archivo={'sí' if x.get('file_name') else 'no'}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ver-reportes", action="store_true", help="solo muestra los reportes que tiene MercadoPago")
    ap.add_argument("--desde", help="YYYY-MM-DD: carga histórica desde ese día (por defecto, los últimos 3 días)")
    args = ap.parse_args()
    config = db.load_config()
    if args.ver_reportes:
        for key in CUENTAS:
            ver_reportes(config, key)
        return
    hasta = _hoy()
    desde = date.fromisoformat(args.desde) if args.desde else hasta - timedelta(days=3)
    errores = []
    for key in CUENTAS:
        if not config["channels"].get(key, {}).get("enabled", True):
            continue
        for paso in (lambda: sync_reportes(config, key, desde, hasta), lambda: sync_pendientes(config, key)):
            try:
                paso()
            except Exception as e:
                errores.append(f"{key}: {e}")
                core.tnlog(f"  ⚠ {key}: {e}")
    for key in TIENDAS:
        try:
            # Pago Nube se recalcula 15 días para atrás: así toma cancelaciones y devoluciones posteriores al pago.
            desde_pn = min(desde, hasta - timedelta(days=15))
            ordenes = _tn_ordenes(config["channels"][key], desde_pn)
            sync_tn_medios(config, key, desde, ordenes)
            sync_pagonube_estimado(config, key, desde_pn, ordenes)
        except Exception as e:
            errores.append(f"{key}: {e}")
            core.tnlog(f"  ⚠ {key}: {e}")
    if errores:
        raise SystemExit("Terminó con errores:\n" + "\n".join(errores))


if __name__ == "__main__":
    main()
