#!/usr/bin/env python3
"""
reposicion/jobs/daily_stock.py — corre 1 vez por día (GitHub Actions cron).

1) Baja stock actual: depósito (TN Pret, con fallback a TN Lavan para SKUs
   exclusivos de esa marca — mismo criterio que core.py) y Full (ML Pret /
   ML Lavan, separados) usando paginación scroll (sin techo).
2) Upsertea repo_stock_snapshot para la fecha de hoy.
3) Compara contra el snapshot anterior: abre/cierra filas en
   repo_quiebre_historial cuando un SKU/destino pasa a 0 o vuelve a tener stock.
4) Sincroniza ventas de los 4 canales y, al final, estima lo que ya habría
   llegado de los pedidos abiertos — solo lo guarda como sugerencia, no marca
   nada recibido. La lógica vive en reposicion/recepciones.py.

Uso local: python3 -m reposicion.jobs.daily_stock
"""

import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from reposicion import core, db, recepciones, ventas_sync

DESTINOS = ("deposito", "full_pret", "full_lavan")
DESTINO_A_COLUMNA = {
    "deposito":   "stock_deposito",
    "full_pret":  "stock_full_pret",
    "full_lavan": "stock_full_lavan",
}


def _stock_deposito_por_sku(products, label):
    """Stock de depósito por SKU, contando cada SKU UNA sola vez.

    Un mismo SKU puede estar en varios productos de Tiendanube (p. ej. durante la
    unificación de productos por tamaño, el producto viejo y el unificado conviven
    con los mismos SKUs). Es el mismo stock físico — Ecomapp sincroniza por SKU —
    así que nunca se suma: se toma un único valor. Si las copias no coinciden
    (sync pendiente), se usa el mayor y se avisa en el log."""
    por_sku, distintos = {}, {}
    for prod in products:
        for variant in prod.get("variants", []):
            sku = str(variant.get("sku") or variant.get("id") or "")
            if not sku:
                continue
            qty = variant.get("stock", 0) or 0
            if sku in por_sku and por_sku[sku] != qty:
                distintos.setdefault(sku, {por_sku[sku]}).add(qty)
            por_sku[sku] = max(qty, por_sku.get(sku, qty))
    if distintos:
        ej = ", ".join(f"{s} {sorted(v)}" for s, v in sorted(distintos.items())[:10])
        core.tnlog(f"  ⚠ {label}: {len(distintos)} SKUs repetidos con stock distinto entre productos "
                   f"(se usó el mayor): {ej}{' ...' if len(distintos) > 10 else ''}")
    return por_sku


def fetch_stock(config):
    """Devuelve ({sku: {'deposito': int, 'full_pret': int, 'full_lavan': int}},
    {'ml_pret': item_details, 'ml_lavan': item_details}) — el segundo valor se
    reusa para sincronizar ventas sin volver a pedir el catálogo ML ese mismo
    día (ver main())."""
    channels = config["channels"]
    stock = defaultdict(lambda: {"deposito": 0, "full_pret": 0, "full_lavan": 0})
    item_details_by_channel = {}

    # ── Depósito: fuente principal es TN Pret ──
    tn_pret_cfg = channels.get("tn_pret")
    skus_tn_pret = set()
    if tn_pret_cfg and tn_pret_cfg.get("enabled", True):
        core.tnlog("→ TN Pret: bajando stock de depósito...")
        products = core.tn_get_products(tn_pret_cfg)
        for sku, qty in _stock_deposito_por_sku(products, "TN Pret").items():
            stock[sku]["deposito"] = qty
            skus_tn_pret.add(sku)
        core.tnlog(f"  ✓ {len(products)} productos TN Pret procesados")

    # SKUs que solo existen en el catálogo de TN Lavan (no están en TN Pret)
    # caen a su propio stock — mismo criterio que build_rows() en core.py
    # (Paso 2). Sin esto, esos SKUs quedaban directamente ausentes de
    # repo_stock_snapshot (ni con 0), lo que rompía en silencio el
    # historial de quiebres y la reconciliación de pedidos para ellos
    # (auditoría 2026-08-20, confirmado con 83 SKUs reales).
    tn_lavan_cfg = channels.get("tn_lavan")
    if tn_lavan_cfg and tn_lavan_cfg.get("enabled", True):
        core.tnlog("→ TN Lavan: bajando stock de depósito para SKUs exclusivos...")
        products = core.tn_get_products(tn_lavan_cfg)
        nuevos = 0
        for sku, qty in _stock_deposito_por_sku(products, "TN Lavan").items():
            if sku in skus_tn_pret:
                continue
            stock[sku]["deposito"] = qty
            nuevos += 1
        core.tnlog(f"  ✓ {nuevos} SKUs exclusivos de TN Lavan sumados al depósito")

    # Si Mercado Libre no entrega Full completo, el resto del relevamiento sigue con el último Full bueno.
    full, item_details_by_channel = fetch_full(config, usar_anterior=True)
    for sku, v in full.items():
        stock[sku]["full_pret"] += v["full_pret"]
        stock[sku]["full_lavan"] += v["full_lavan"]

    return stock, item_details_by_channel


def full_anterior(config):
    """{sku: {'full_pret', 'full_lavan'}} de la última lectura completa de Full (repo_full_vivo, cada hora)."""
    return {r["sku"]: r for r in db.select(config, "repo_full_vivo", params={
        "select": "sku,full_pret,full_lavan,actualizado_at", "order": "sku.asc"})}


def conservar_no_leidas(config, stock, destino, no_leidas):
    """Las publicaciones que Mercado Libre no entregó no están en 0: sus SKUs conservan el dato anterior."""
    if not no_leidas:
        return
    skus = {r["sku"] for r in db.select(config, "repo_items_ml_cache", params={
        "select": "item_id,sku", "item_id": f"in.({','.join(no_leidas)})", "order": "item_id.asc"}) if r["sku"]}
    anterior = full_anterior(config)
    for sku in skus:
        previo = (anterior.get(sku) or {}).get(destino) or 0
        if previo > stock[sku][destino]:
            stock[sku][destino] = previo


def guardar_pools(config, canal, item_details):
    """Recuerda qué depósitos Full hay y de qué SKU son, para que la lectura de cada hora no relea las publicaciones."""
    ahora = datetime.now(timezone.utc).isoformat()
    filas = [{"inventory_id": inv, "canal": canal, "sku": sku, "visto_at": ahora}
             for inv, sku in sorted(core.ml_full_pools(item_details).items())]
    if filas:
        db.upsert(config, "repo_full_pools", filas, on_conflict="inventory_id")


def full_por_pools(config, canal, token, destino):
    """{sku: unidades en Full} preguntando solo el stock de cada depósito Full de la última lectura completa.
    Levanta core.LecturaIncompleta si no hay depósitos guardados o si faltó leer más que lo tolerable."""
    filas = db.select(config, "repo_full_pools", params={
        "select": "inventory_id,sku,visto_at", "canal": f"eq.{canal}", "order": "inventory_id.asc"})
    ultima = max((f["visto_at"] for f in filas), default=None)
    pools = {f["inventory_id"]: f["sku"] for f in filas if f["visto_at"] == ultima}
    if not pools:
        raise core.LecturaIncompleta("todavía no hay depósitos Full guardados")
    sin_leer = []
    cantidades = core.ml_inventory_quantities(token, sorted(pools), sin_leer)
    if len(sin_leer) > max(3, len(pools) * core.MAX_SIN_LEER):
        raise core.LecturaIncompleta(f"faltó leer {len(sin_leer)} de {len(pools)} depósitos Full")
    stock = defaultdict(int)
    for inv, sku in pools.items():
        stock[sku] += cantidades.get(inv, 0)
    if sin_leer:  # lo que no contestó no está en 0: queda el dato anterior si es mayor
        anterior = full_anterior(config)
        for sku in {pools[i] for i in sin_leer}:
            stock[sku] = max(stock[sku], (anterior.get(sku) or {}).get(destino) or 0)
    return dict(stock)


def fetch_full_liviano(config):
    """Como fetch_full pero sin leer publicaciones (unas 700 consultas chicas en vez de todo el catálogo)."""
    stock = defaultdict(lambda: {"full_pret": 0, "full_lavan": 0})
    for canal, destino in (("ml_pret", "full_pret"), ("ml_lavan", "full_lavan")):
        cfg = config["channels"].get(canal)
        if not cfg or not cfg.get("enabled", True):
            continue
        porsku = full_por_pools(config, canal, core.ml_ensure_token(canal, cfg), destino)
        for sku, qty in porsku.items():
            stock[sku][destino] += qty
        core.tnlog(f"  ✓ {cfg['label']}: stock Full leído por depósito")
    return stock


def fetch_full(config, usar_anterior=False):
    """Stock Full de ML Pret y ML Lavan, separados: ({sku: {'full_pret', 'full_lavan'}},
    {canal: item_details}). Lo usan este job y reposicion/jobs/full_stock.py (cada hora).

    Si una cuenta no se pudo leer completa levanta core.LecturaIncompleta o, con `usar_anterior`, usa para esa
    cuenta la última lectura completa. Nunca devuelve en 0 lo que no se leyó."""
    channels = config["channels"]
    stock = defaultdict(lambda: {"full_pret": 0, "full_lavan": 0})
    item_details_by_channel = {}

    full_key_by_channel = {"ml_pret": "full_pret", "ml_lavan": "full_lavan"}
    for chan_key, destino in full_key_by_channel.items():
        cfg = channels.get(chan_key)
        if not cfg or not cfg.get("enabled", True):
            continue
        core.tnlog(f"→ {cfg['label']}: bajando stock Full (scroll)...")
        token = core.ml_ensure_token(chan_key, cfg)
        no_leidas = []
        try:
            details = core.ml_catalogo_completo(token, cfg["user_id"], no_leidas)
            core.ml_refresh_full_quantities(token, details)
        except core.LecturaIncompleta as e:
            if not usar_anterior:
                raise
            try:  # los depósitos Full se pueden leer aunque Mercado Libre no entregue las publicaciones
                for sku, qty in full_por_pools(config, chan_key, token, destino).items():
                    stock[sku][destino] = qty
                core.tnlog(f"  ⚠ {cfg['label']}: {e}. Se leyó solo el stock de los depósitos Full conocidos")
                continue
            except core.LecturaIncompleta as e2:
                core.tnlog(f"  ⚠ {cfg['label']}: {e2}")
            anterior = full_anterior(config)
            for sku, v in anterior.items():
                stock[sku][destino] = v[destino] or 0
            fecha = max((v["actualizado_at"] for v in anterior.values()), default="sin datos")
            core.tnlog(f"  ⚠ {cfg['label']}: {e}. Se usa el Full de la última lectura completa ({fecha})")
            continue
        item_details_by_channel[chan_key] = details
        stock_full, _stock_nofull = core.ml_stock_by_sku(details)
        for sku, qty in stock_full.items():
            stock[sku][destino] += qty
        conservar_no_leidas(config, stock, destino, no_leidas)
        guardar_pools(config, chan_key, details)
        core.tnlog(f"  ✓ {cfg['label']}: {len(stock_full)} SKUs con stock Full")

    return stock, item_details_by_channel


def upsert_productos(config, skus):
    """Upsert 'bare' (solo sku) para que la FK de repo_stock_snapshot no falle
    con SKUs nuevos — ignora duplicados, nunca pisa proveedor_manual/descontinuado
    ya seteados por un usuario."""
    rows = [{"sku": sku} for sku in skus]
    db.insert(config, "repo_productos", rows, ignore_duplicates=True)


def upsert_snapshot(config, stock_by_sku, fecha):
    rows = [
        {
            "fecha": fecha,
            "sku": sku,
            "stock_deposito": v["deposito"],
            "stock_full_pret": v["full_pret"],
            "stock_full_lavan": v["full_lavan"],
        }
        for sku, v in stock_by_sku.items()
    ]
    db.upsert(config, "repo_stock_snapshot", rows, on_conflict="fecha,sku")
    return rows


def previous_snapshot_by_sku(config, fecha_hoy):
    """Último relevamiento anterior a hoy, uno por SKU (para detectar transiciones).

    Se lee SOLO esa fecha. Antes se traía todo el historial para quedarse con la
    fila más nueva de cada SKU: crecía ~9.000 filas por día y el 3/12/2026, con
    casi un millón, la base devolvió error y se cayó la corrida entera."""
    ultima = db.select_una(config, "repo_stock_snapshot", params={
        "select": "fecha", "fecha": f"lt.{fecha_hoy}", "order": "fecha.desc",
    })
    if not ultima:
        return {}
    rows = db.select(config, "repo_stock_snapshot", params={
        "select": "sku,fecha,stock_deposito,stock_full_pret,stock_full_lavan",
        "fecha": f"eq.{ultima['fecha']}",
        "order": "sku.asc",
    })
    return {r["sku"]: r for r in rows}


def detect_quiebres(config, hoy_rows, prev_by_sku, fecha_hoy):
    nuevas_aperturas = []
    for row in hoy_rows:
        sku = row["sku"]
        prev = prev_by_sku.get(sku)
        if prev is None:
            continue  # sin dato anterior, no podemos comparar transición
        for destino in DESTINOS:
            col = DESTINO_A_COLUMNA[destino]
            stock_prev = prev.get(col, 0) or 0
            stock_hoy = row.get(col, 0) or 0
            if stock_prev > 0 and stock_hoy == 0:
                nuevas_aperturas.append({
                    "sku": sku,
                    "destino": destino,
                    "fecha_quiebre": fecha_hoy,
                    "stock_previo": stock_prev,
                })
            elif stock_prev == 0 and stock_hoy > 0:
                # Cierra el quiebre abierto (si había uno) para este sku/destino
                db.patch(config, "repo_quiebre_historial",
                         params={"sku": f"eq.{sku}", "destino": f"eq.{destino}",
                                 "fecha_reposicion": "is.null"},
                         body={"fecha_reposicion": fecha_hoy})
    if nuevas_aperturas:
        # ignore_duplicates: el índice único parcial evita duplicar un quiebre
        # ya abierto si el job corre más de una vez el mismo día.
        db.insert(config, "repo_quiebre_historial", nuevas_aperturas, ignore_duplicates=True)
    core.tnlog(f"  {len(nuevas_aperturas)} quiebres nuevos detectados")


def recalcular_lotes(config, tanda=50):
    """Recalcula cuánto queda de cada ingreso, de a `tanda` productos: todo junto tardaría más de lo que la base
    permite en un pedido."""
    skus = sorted({r["sku"] for r in db.select(config, "repo_ingresos", params={"select": "sku", "order": "id.asc"})})
    return sum(db.rpc(config, "repo_calcular_lotes", {"p_skus": skus[i:i + tanda]}) or 0
               for i in range(0, len(skus), tanda))


def main():
    config = db.load_config()
    fecha_hoy = date.today().isoformat()

    core.tnlog(f"═══ Stock diario — {fecha_hoy} ═══")
    stock_by_sku, item_details_by_channel = fetch_stock(config)
    core.tnlog(f"  {len(stock_by_sku)} SKUs con stock relevado")

    prev_by_sku = previous_snapshot_by_sku(config, fecha_hoy)

    upsert_productos(config, stock_by_sku.keys())
    hoy_rows = upsert_snapshot(config, stock_by_sku, fecha_hoy)

    detect_quiebres(config, hoy_rows, prev_by_sku, fecha_hoy)

    core.tnlog("→ Sincronizando ventas incrementales de los 4 canales...")
    for canal in ("tn_pret", "tn_lavan", "ml_pret", "ml_lavan"):
        try:
            ventas_sync.sync_incremental(config, canal, item_details=item_details_by_channel.get(canal))
        except Exception as e:
            core.tnlog(f"  ⚠ Sync de ventas falló para {canal}: {e}")

    # Después del sync de ventas: la detección de mercadería recibida usa las
    # ventas desde el pedido (ver reposicion/recepciones.py).
    recepciones.reconciliar_pedidos(config, stock_by_sku)

    # Ingresos de mercadería (subas de stock de los últimos 7 días; con 14 el pedido quedaba cerca del tiempo máximo
    # de la base). Va después del sync porque descuenta lo que se explica por ventas. Si falla no frena el resto: la
    # próxima corrida lo recalcula.
    try:
        desde = (date.today() - timedelta(days=7)).isoformat()
        core.tnlog(f"✓ Ingresos de mercadería: {db.rpc(config, 'repo_detectar_ingresos', {'p_desde': desde})}")
        core.tnlog(f"✓ Lotes recalculados: {recalcular_lotes(config)}")
    except Exception as e:
        core.tnlog(f"  ⚠ Ingresos de mercadería falló: {e}")

    core.tnlog("✓ Job diario terminado")


if __name__ == "__main__":
    main()
