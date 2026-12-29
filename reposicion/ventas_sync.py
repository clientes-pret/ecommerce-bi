#!/usr/bin/env python3
"""
reposicion/ventas_sync.py — sincronización incremental de órdenes de venta a
repo_ventas_items, para que reposicion/jobs/weekly_calc.py deje de re-pedir
60 días completos de órdenes en vivo en cada corrida (el cuello de botella
real: ~22000 órdenes de ML Pret cada vez).

No reemplaza la lógica de negocio de core.py — solo decide QUÉ ventana de
tiempo pedirle a cada API (incremental por `updated_at`/`date_last_updated`
en vez de la ventana fija de 60 días) y persiste el resultado aplanado
(core.tn_orders_to_lines/ml_orders_to_lines) en la tabla.
"""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import requests

from reposicion import core, db, scorecard_tn_sync

CANAL_TIPO = {"tn_pret": "tn", "tn_lavan": "tn", "ml_pret": "ml", "ml_lavan": "ml"}


def _tn_orders_updated_since(cfg, since_iso):
    """Órdenes de TN actualizadas desde `since_iso` — paginado simple, sin
    depender de core.DATE_FROM_ISO (esa es la ventana fija de 60d que usa el
    fetch en vivo; acá la ventana es dinámica según el cursor de sync).

    Devuelve (orders_validas, order_ids_cancelados) — una orden que ya se
    había sincronizado como venta puede pasar a 'cancelled' después; sin
    trackear esto acá, esa venta fantasma quedaba contando para siempre en
    la ventana de 60 días (auditoría 2026-08-20, confirmado con órdenes
    reales: 2047482061, 2044060965, 2042496324)."""
    base = f"https://api.tiendanube.com/v1/{cfg['store_id']}"
    orders, cancelados, page = [], [], 1
    while True:
        r = requests.get(f"{base}/orders", headers=core.tn_headers(cfg), params={
            "per_page": 200, "page": page, "updated_at_min": since_iso,
            "fields": "id,created_at,status,payment_status,products,subtotal,discount,discount_gateway",
        }, timeout=60)
        if r.status_code == 404 and page > 1:
            break  # TN responde 404 al pedir una página después de la última
        if r.status_code != 200:
            raise RuntimeError(f"TN orders (sync) error {r.status_code} [{cfg['label']}]: {r.text[:200]}")
        batch = r.json()
        if not batch:
            break
        for o in batch:
            if o.get("status") == "cancelled":
                cancelados.append(str(o["id"]))
            elif o.get("payment_status") in ("paid", "authorized"):
                orders.append(o)
        if len(batch) < 200:
            break
        page += 1
        time.sleep(0.5)
    return orders, cancelados


# Mercado Libre no deja paginar sin límite: pasado este offset se corta. Si una
# ventana trae más órdenes que esto, se parte al medio y se pide cada mitad.
ML_MAX_ORDENES_POR_VENTANA = 5000
_ML_FECHA = "%Y-%m-%dT%H:%M:%S.000-00:00"


def _ml_orders_updated_since(key, cfg, since_iso, until_iso):
    """Órdenes de ML actualizadas en [since_iso, until_iso]. Devuelve
    (orders_pagadas, order_ids_cancelados): trae todas las actualizadas (no
    filtra por pagas) para poder detectar cancelaciones de ventas ya guardadas.

    Si la ventana tiene más órdenes que ML_MAX_ORDENES_POR_VENTANA se subdivide.
    Antes se cortaba ahí, y como el orden es por fecha ascendente se perdían
    justo las ventas MÁS NUEVAS (4/12/2026: ML Pret sin ventas desde el 1/12).

    Si la API no responde levanta error, para que el cursor de sync NO avance
    sobre una ventana que no se leyó entera."""
    token = core.ml_ensure_token(key, cfg)
    por_id = {}

    def pedir(desde, hasta):
        offset, limit = 0, 50
        while True:
            data = core.ml_get("https://api.mercadolibre.com/orders/search", token, params={
                "seller": cfg["user_id"],
                "order.date_last_updated.from": desde.strftime(_ML_FECHA),
                "order.date_last_updated.to": hasta.strftime(_ML_FECHA),
                "sort": "date_asc", "offset": offset, "limit": limit,
            })
            if data is None:
                raise RuntimeError(f"Mercado Libre no respondió las órdenes de {cfg['label']} "
                                   f"({desde:%d/%m %H:%M} a {hasta:%d/%m %H:%M}, offset {offset})")
            total = (data.get("paging") or {}).get("total", 0)
            if offset == 0 and total > ML_MAX_ORDENES_POR_VENTANA:
                if hasta - desde <= timedelta(minutes=1):
                    raise RuntimeError(f"{total} órdenes en un minuto para {cfg['label']}")
                medio = (desde + (hasta - desde) / 2).replace(microsecond=0)
                pedir(desde, medio)
                pedir(medio, hasta)
                return
            batch = data.get("results", [])
            for o in batch:
                por_id[str(o["id"])] = o  # el borde entre dos mitades puede repetir una orden
            if len(batch) < limit:
                return
            offset += limit
            time.sleep(0.35)

    pedir(datetime.strptime(since_iso, _ML_FECHA).replace(tzinfo=timezone.utc),
          datetime.strptime(until_iso, _ML_FECHA).replace(tzinfo=timezone.utc))
    orders = [o for o in por_id.values() if o.get("status") == "paid"]
    cancelados = [i for i, o in por_id.items() if o.get("status") == "cancelled"]
    return orders, cancelados


def _dedupe_lineas(lines):
    """Una orden puede traer el mismo (item_id, sku) en más de una línea (ej.
    TN a veces separa la misma unidad en dos entradas de 'products') — el
    unique constraint de repo_ventas_items es por (order_id, item_id, sku), y
    Postgres rechaza un upsert que toque la misma fila dos veces en un solo
    comando. Se suma la cantidad en vez de descartar una de las dos."""
    por_clave = {}
    for l in lines:
        clave = (l["order_id"], l["item_id"], l["sku"])
        if clave in por_clave:
            previa = por_clave[clave]
            total = previa["cantidad"] + l["cantidad"]
            for campo in ("precio_unit", "comision_unit"):  # precio promedio de las dos
                a, b = previa.get(campo), l.get(campo)
                if a is not None and b is not None and total:
                    previa[campo] = round((float(a) * previa["cantidad"] + float(b) * l["cantidad"]) / total, 2)
            previa["cantidad"] = total
        else:
            por_clave[clave] = dict(l)
    return list(por_clave.values())


def _marcar_canceladas(config, canal_key, order_ids):
    """Pone estado='cancelada' en todas las líneas ya guardadas de estas
    órdenes — no se borran (mismo criterio que repo_pedidos: baja lógica,
    mantiene historial). weekly_calc.py ya filtra por estado=activa, así
    que esto las saca del cálculo de velocidad/alertas/sugerencias."""
    if not order_ids:
        return
    for i in range(0, len(order_ids), 200):
        lote = order_ids[i:i + 200]
        db.patch(config, "repo_ventas_items", params={
            "canal": f"eq.{canal_key}", "order_id": f"in.({','.join(lote)})",
        }, body={"estado": "cancelada"})


def _guardar_lineas(config, canal_key, lines, orders_count, cancelados=None, notas=None):
    lines = _dedupe_lineas(lines)
    for l in lines:
        l["canal"] = canal_key
    if lines:
        db.upsert(config, "repo_ventas_items", lines, on_conflict="canal,order_id,item_id,sku")
    if cancelados:
        _marcar_canceladas(config, canal_key, cancelados)
        core.tnlog(f"  ✓ {canal_key}: {len(cancelados)} órdenes canceladas marcadas en repo_ventas_items")
    ahora = datetime.now(timezone.utc).isoformat()
    db.upsert(config, "repo_sync_estado", [{
        "canal": canal_key,
        "cursor_desde": ahora,
        "ultima_corrida": ahora,
        "ordenes_sync": orders_count,
        "notas": notas,
    }], on_conflict="canal")


def sync_incremental(config, canal_key, item_details=None, buffer_days=3):
    """Trae solo las órdenes nuevas/actualizadas desde el último cursor (con
    un buffer hacia atrás para cubrir correcciones tardías de estado, ej. una
    orden que pasa a 'paid' unos días después de creada, o que se cancela)
    y las persiste."""
    cfg = config["channels"][canal_key]
    if not cfg.get("enabled", True):
        return []

    estado = db.select(config, "repo_sync_estado", params={"canal": f"eq.{canal_key}"})
    cursor_previo = estado[0]["cursor_desde"] if estado and estado[0].get("cursor_desde") else None
    ahora = datetime.now(timezone.utc)
    base = datetime.fromisoformat(cursor_previo) if cursor_previo else (ahora - timedelta(days=60))
    desde = base - timedelta(days=buffer_days)

    tipo = CANAL_TIPO[canal_key]
    if tipo == "tn":
        orders, cancelados = _tn_orders_updated_since(cfg, desde.strftime("%Y-%m-%dT%H:%M:%SZ"))
        lines = core.tn_orders_to_lines(orders)
    else:
        since_iso = desde.strftime("%Y-%m-%dT%H:%M:%S.000-00:00")
        until_iso = ahora.strftime("%Y-%m-%dT%H:%M:%S.000-00:00")
        orders, cancelados = _ml_orders_updated_since(canal_key, cfg, since_iso, until_iso)
        lines = core.ml_orders_to_lines(orders, item_details)

    _guardar_lineas(config, canal_key, lines, len(orders), cancelados=cancelados)
    core.tnlog(f"  ✓ {canal_key}: sync incremental — {len(orders)} órdenes, {len(lines)} líneas "
               f"(desde {desde.date().isoformat()})")
    return lines


def backfill(config, canal_key, days=365, item_details=None):
    """Carga histórica inicial — reusa tn_get_orders/ml_get_orders tal cual
    (mismo código que el fetch en vivo), solo con una ventana grande."""
    cfg = config["channels"][canal_key]
    tipo = CANAL_TIPO[canal_key]
    core.configure(days=days, coverage_days=core.COVERAGE_DAYS)

    if tipo == "tn":
        orders = core.tn_get_orders(cfg)
        lines = core.tn_orders_to_lines(orders)
    else:
        orders, _token = core.ml_get_orders(canal_key, cfg)
        lines = core.ml_orders_to_lines(orders, item_details)

    _guardar_lineas(config, canal_key, lines, len(orders), notas=f"backfill {days}d")
    core.tnlog(f"✓ Backfill {canal_key}: {len(orders)} órdenes, {len(lines)} líneas")
    return lines


def completar_precios(config, canal_key, dias=120, tanda_dias=5):
    """Pone precio y comisión a ventas ya guardadas de los últimos `dias`. No agrega ventas ni cambia cantidades:
    solo completa esas columnas (repo_ventas_poner_precio). Guarda por tandas, se puede volver a correr."""
    cfg = config["channels"][canal_key]
    ahora = datetime.now(timezone.utc)
    desde, total = ahora - timedelta(days=dias), 0
    while desde < ahora:
        if CANAL_TIPO[canal_key] == "tn":
            hasta = ahora
            orders, _ = _tn_orders_updated_since(cfg, desde.strftime("%Y-%m-%dT%H:%M:%SZ"))
            lines = core.tn_orders_to_lines(orders)
        else:
            hasta = min(ahora, desde + timedelta(days=tanda_dias))
            orders, _ = _ml_orders_updated_since(canal_key, cfg, desde.strftime(_ML_FECHA), hasta.strftime(_ML_FECHA))
            lines = core.ml_orders_to_lines(orders)
        campos = ("order_id", "item_id", "sku", "precio_unit", "comision_unit", "pago", "envio_id")
        lines = [{c: l[c] for c in campos} for l in _dedupe_lineas(lines) if l["precio_unit"] is not None]
        for i in range(0, len(lines), 1000):
            total += db.rpc(config, "repo_ventas_poner_precio", {"p_canal": canal_key, "p_lineas": lines[i:i + 1000]}) or 0
        core.tnlog(f"  {canal_key}: precios hasta {hasta:%d/%m}")
        desde = hasta
    core.tnlog(f"✓ {canal_key}: precios completados")
    return total


def costo_envio_vendedor(costos, user_id):
    """Lo que Mercado Libre le cobra al vendedor por un envío (respuesta de /shipments/{id}/costs). None = sin dato."""
    if not isinstance(costos, dict) or not isinstance(costos.get("senders"), list):
        return None
    propios = [s for s in costos["senders"] if str(s.get("user_id")) == str(user_id)] or costos["senders"]
    return round(sum(float(s.get("cost") or 0) for s in propios), 2)


def completar_envios(config, canal_key, dias=15, maximo=5000, tanda=400):
    """Pone lo que Mercado Libre cobró de envío a las ventas que todavía no lo tienen, de la más nueva a la más vieja.
    El costo es por envío: repo_ventas_poner_envio lo reparte entre los productos que viajaron juntos, según su precio.
    Guarda por tandas, se puede cortar y volver a correr. Devuelve (envíos completados, envíos sin respuesta)."""
    cfg = config["channels"][canal_key]
    ids = db.rpc(config, "repo_envios_faltantes", {"p_canal": canal_key, "p_dias": dias, "p_max": maximo}) or []
    hechos = sin_dato = 0
    for i in range(0, len(ids), tanda):
        token = core.ml_ensure_token(canal_key, cfg)
        lote = ids[i:i + tanda]
        with ThreadPoolExecutor(max_workers=6) as ex:
            res = list(ex.map(lambda e: costo_envio_vendedor(
                core.ml_get(f"https://api.mercadolibre.com/shipments/{e}/costs", token, retries=3), cfg["user_id"]), lote))
        filas = [{"envio_id": e, "costo": c} for e, c in zip(lote, res) if c is not None]
        if filas:
            db.rpc(config, "repo_ventas_poner_envio", {"p_canal": canal_key, "p_envios": filas})
        hechos += len(filas)
        sin_dato += len(lote) - len(filas)
        if len(filas) < len(lote) / 2:  # Mercado Libre no está respondiendo: no insistir, queda para la próxima
            raise RuntimeError(f"{canal_key}: Mercado Libre no entregó el costo de {len(lote) - len(filas)} de {len(lote)} envíos")
    return hechos, sin_dato


def envio_a_cargo_tn(orden, zonas):
    """Lo que la tienda puso de su bolsillo en el envío de una orden de Tiendanube: el costo (mismas reglas que el
    Scorecard) menos lo que pagó el cliente. None = no se sabe cuánto costó."""
    costo, motivo = scorecard_tn_sync.costo_envio(orden, zonas)
    if motivo:
        return None
    return round(max(0.0, costo - core._numero(orden.get("shipping_cost_customer"))), 2)


def completar_envios_tn(config, canales=("tn_pret", "tn_lavan"), dias=15, hoy=None):
    """Pone el envío a cargo de la tienda en las ventas de Tiendanube de los últimos `dias` (recalcula cada vez).
    Las zonas salen de 75 días de órdenes de Pret, igual que en el Scorecard. Devuelve {canal: (órdenes, sin dato)}."""
    hoy = hoy or datetime.now(scorecard_tn_sync.AR).date()
    pret = scorecard_tn_sync.traer_ordenes(config["channels"]["tn_pret"],
                                           hoy - timedelta(days=max(dias, scorecard_tn_sync.DIAS_ZONAS)), hoy)
    zonas, res = scorecard_tn_sync.mapa_zonas(pret), {}
    for canal in canales:
        ordenes = pret if canal == "tn_pret" else scorecard_tn_sync.traer_ordenes(
            config["channels"][canal], hoy - timedelta(days=dias), hoy)
        pagas = [o for o in ordenes if o.get("status") != "cancelled" and o.get("payment_status") == "paid"]
        filas = [{"order_id": str(o["id"]), "costo": envio_a_cargo_tn(o, zonas)} for o in pagas]
        con = [f for f in filas if f["costo"] is not None]
        for i in range(0, len(con), 1000):
            db.rpc(config, "repo_ventas_poner_envio_tn", {"p_canal": canal, "p_ordenes": con[i:i + 1000]})
        res[canal] = (len(con), len(filas) - len(con))
    return res
