#!/usr/bin/env python3
"""
reposicion/core.py — lógica de negocio de reposición.

Extraído tal cual (mismas fórmulas, mismos umbrales) de generar_reporte.py
mediante ast.get_source_segment — no se reescribió ninguna función de
cálculo. generar_reporte.py sigue existiendo como script CLI de respaldo
(genera los 3 Excel como siempre) durante la transición a esta app.

Uso típico desde un job:

    from reposicion import core
    core.configure(days=60, coverage_days=60)
    core.load_supplier_map()
    results = core.fetch_all(CONFIG["channels"])
    rows = core.build_rows(results)

`rows` es una lista de dicts con las mismas claves (en español) que ya
consume write_excel_reposicion()/write_excel_sobrestock() en
generar_reporte.py — los jobs de esta carpeta las mapean a las tablas
repo_* de Supabase.
"""

import csv, io, json, re, time, threading, traceback
import requests
from datetime import datetime, timedelta, timezone
from collections import defaultdict

# ─── VENTANA DE TIEMPO / PARÁMETROS ────────────────────────────────────────────
# Estado de módulo, seteado por configure() antes de fetch_all()/build_rows()
# (mismo valor que generar_reporte.py calculaba a partir de argparse al importar).

DAYS          = 60
COVERAGE_DAYS = 30
NOW           = datetime.now(timezone.utc)
DATE_FROM     = NOW - timedelta(days=DAYS)
DATE_FROM_ISO = DATE_FROM.strftime("%Y-%m-%dT%H:%M:%SZ")
DATE_FROM_STR = DATE_FROM.strftime("%Y-%m-%d")
DATE_TO_STR   = NOW.strftime("%Y-%m-%d")


def configure(days=60, coverage_days=30, now=None):
    """Fija la ventana de ventas (`days`) y el target de cobertura
    (`coverage_days`, default de negocio: 30 — ver repo_settings.coverage_days
    en Supabase, editable desde la app). Llamar antes de fetch_all()/build_rows()."""
    global DAYS, COVERAGE_DAYS, NOW, DATE_FROM, DATE_FROM_ISO, DATE_FROM_STR, DATE_TO_STR
    DAYS          = days
    COVERAGE_DAYS = coverage_days
    NOW           = now or datetime.now(timezone.utc)
    DATE_FROM     = NOW - timedelta(days=DAYS)
    DATE_FROM_ISO = DATE_FROM.strftime("%Y-%m-%dT%H:%M:%SZ")
    DATE_FROM_STR = DATE_FROM.strftime("%Y-%m-%d")
    DATE_TO_STR   = NOW.strftime("%Y-%m-%d")


def tnlog(msg):
    print(f"  {msg}", flush=True)


# ─── DÍAS CON STOCK (divisor de la velocidad) ───────────────────────────────
# {sku: {"deposito": n, "full_pret": n, "full_lavan": n, "full": n}} = cantidad
# de días de la ventana en que el SKU tuvo stock > 0 según repo_stock_snapshot.
# Lo carga weekly_calc con set_stock_days(). Vacío (ej. generar_reporte.py o
# tests) = comportamiento anterior: divisor = días desde que se creó el producto.
STOCK_DAYS = {}

# Ventana del "ritmo reciente". La velocidad que se usa es el MAYOR entre el promedio
# de la ventana (ventas / días con stock) y el ritmo de los últimos RECENT_DAYS días
# (decisión del usuario 2026-11-05: un pico reciente tiene que verse enseguida; una
# baja reciente no baja la velocidad de golpe).
RECENT_DAYS = 7

# Cuánto del exceso del ritmo reciente sobre el promedio se suma a la velocidad.
# Antes era max(promedio, reciente) (= peso 1.0): backtest 2026-11-19 con 2.066
# observaciones (ventana 60 d, predicción a 14 d) mostró que sobreestimaba 32 % en
# agregado (error por SKU 0,71). Con peso 0,25 el sesgo baja a 1,03 y el error a 0,56.
# Se mantiene el criterio del usuario (2026-11-05): un pico reciente sube la velocidad
# enseguida y una baja reciente NO la baja (el exceso nunca es negativo).
RECENT_WEIGHT = 0.25


# Muestra mínima del promedio (decisión del usuario 2026-11-20). Con muy pocos días con
# stock Y pocas unidades vendidas, ventas / días con stock extrapola una muestra ínfima
# (ej. 3 ventas en 4 días con stock = 0,75/día → 45 uds a 60 d, cuando en 60 días vendió 3).
# Si el SKU tuvo < MIN_DIAS_MUESTRA días con stock Y vendió < MIN_UNIDADES_MUESTRA, el divisor
# del promedio sube a MIN_DIAS_MUESTRA (nunca más que la antigüedad del producto). Con
# MIN_UNIDADES_MUESTRA o más ventas hay evidencia real y no se toca (lanzamientos fuertes).
MIN_DIAS_MUESTRA = 14
MIN_UNIDADES_MUESTRA = 10


def combinar_velocidad(promedio, reciente):
    """Velocidad diaria = promedio (ventas / días con stock) + RECENT_WEIGHT del
    exceso del ritmo de los últimos RECENT_DAYS días sobre ese promedio."""
    return promedio + RECENT_WEIGHT * max(0, reciente - promedio)


# ─── TOPE DE LA SUGERENCIA DE FULL ──────────────────────────────────────────
# Pedido del usuario (2026-11-27): la sugerencia de Full tiene que parecerse a la del panel de Mercado Libre; quedar
# un poco abajo no molesta, pedir muy por arriba sí. La velocidad (ventas / días con stock) proyecta a un producto
# agotado como si hubiera seguido vendiendo a su mejor ritmo (caso PRET-BO150X140BLANCO: 643 contra 259 del panel).
# El tope usa el ritmo de CALENDARIO: nunca sube la sugerencia, solo la recorta. Ajustado con 9 productos del panel.
DIAS_TOPE_FULL = 90   # ventana larga: todas las ventas de ML de esa cuenta (Full o no)


def edad_en_dias(created_at_str):
    """Días desde que se creó el producto, SIN recortar a la ventana (days_active recorta a DAYS).
    Sin fecha válida devuelve DIAS_TOPE_FULL (se trata como producto con toda la historia)."""
    try:
        created = datetime.fromisoformat(created_at_str.replace("Z", "+00:00"))
        return max(1, (NOW - created).days)
    except Exception:
        return DIAS_TOPE_FULL


def tope_full(stock_full, ventas_full, ventas_ml_largo, edad_dias, coverage=None):
    """Máximo a enviar a Full: el mayor ritmo de calendario entre las ventas Full de la ventana (DAYS) y todas las
    ventas en ML de la cuenta en DIAS_TOPE_FULL, llevado a `coverage` días, menos el stock en Full. Un producto
    nuevo se mide sobre los días que existe (`edad_dias`)."""
    if coverage is None:
        coverage = COVERAGE_DAYS
    ritmo = max((ventas_full or 0) / max(1, min(DAYS, edad_dias)),
                (ventas_ml_largo or 0) / max(1, min(DIAS_TOPE_FULL, edad_dias)))
    return max(0, round(ritmo * coverage - stock_full))


def set_stock_days(dias_por_sku):
    global STOCK_DAYS
    STOCK_DAYS = dias_por_sku or {}


def contar_dias_con_stock(filas):
    """filas: dicts de repo_stock_snapshot (fecha, sku, stock_deposito,
    stock_full_pret, stock_full_lavan). Devuelve el dict para set_stock_days().
    "full" = día con stock en cualquiera de los dos pools Full.
    "vendible_<marca>" = día con stock en depósito o en el Full de esa marca;
    "vendible" = con stock en cualquier lado. "fechas_full_<marca>" = días con
    stock en ese pool Full (ver skus_full_sin_stock). "fechas_deposito" = días
    con stock en depósito (ver sumar_dias_con_venta)."""
    destinos = ("deposito", "full_pret", "full_lavan", "full",
                "vendible_pret", "vendible_lavan", "vendible")
    dias = defaultdict(lambda: {k: 0 for k in destinos} | {k + "_7d": 0 for k in destinos}
                       | {"fechas_full_pret": set(), "fechas_full_lavan": set(), "fechas_deposito": set()})
    # Los snapshots con fecha posterior a este corte son los últimos RECENT_DAYS días.
    corte = (NOW - timedelta(days=RECENT_DAYS)).strftime("%Y-%m-%d")
    for r in filas:
        d = dias[r["sku"]]
        dep, fp, fl = (r.get("stock_deposito") or 0), (r.get("stock_full_pret") or 0), (r.get("stock_full_lavan") or 0)
        con_stock = {"deposito": dep > 0, "full_pret": fp > 0, "full_lavan": fl > 0, "full": fp > 0 or fl > 0,
                     "vendible_pret": dep > 0 or fp > 0, "vendible_lavan": dep > 0 or fl > 0,
                     "vendible": dep > 0 or fp > 0 or fl > 0}
        for pool, qty in (("fechas_deposito", dep), ("fechas_full_pret", fp), ("fechas_full_lavan", fl)):
            if qty > 0:
                d[pool].add(str(r.get("fecha", ""))[:10])
        reciente = str(r.get("fecha", "")) > corte
        for k, ok in con_stock.items():
            if ok:
                d[k] += 1
                if reciente:
                    d[k + "_7d"] += 1
    return dict(dias)


def ventas_deposito_por_dia(results):
    """{sku: {fecha: unidades}} de las ventas que cuentan para depósito:
    Tiendanube (las dos tiendas), revendedores y Mercado Libre no-Full."""
    ventas = defaultdict(lambda: defaultdict(int))
    for canal in ("tn_pret", "tn_lavan", "revendedores"):
        for o in results.get(canal, {}).get("orders", []):
            dia = str(o.get("created_at", ""))[:10]
            for p in o.get("products", []):
                sku = str(p.get("sku") or p.get("variant_id") or "")
                if sku and dia:
                    ventas[sku][dia] += p.get("quantity", 1)
    for canal in ("ml_pret", "ml_lavan"):
        por_dia = defaultdict(list)
        for o in results.get(canal, {}).get("orders", []):
            por_dia[str(o.get("date_created", ""))[:10]].append(o)
        for dia, del_dia in por_dia.items():
            _, no_full = ml_sales_full_split(del_dia, results[canal].get("item_details", {}))
            for sku, unidades in no_full.items():
                if dia:
                    ventas[sku][dia] += unidades
    return {sku: dict(d) for sku, d in ventas.items()}


# Parte de las ventas de depósito que tiene que haber caído en días con la foto
# en 0 para considerar que la foto no representa los días en que se pudo vender.
PARTE_VENTAS_SIN_FOTO = 0.5


def sumar_dias_con_venta(ventas_por_sku):
    """Corrige el divisor cuando la MAYORÍA de las ventas de depósito de un SKU
    cayó en días en que la foto de stock decía 0 (o no existe): esos días con
    venta fueron días en que se pudo vender. Sin esto se dividían ventas de un
    mes por uno o dos días con stock (caso 4/12/2026 PRET-BO150X140ROSA: 185
    ventas / 1 día → pedía 5.285 unidades). Con unas pocas ventas sueltas sin
    stock no se toca nada.

    Solo corrige SKUs que ya tienen algún día con stock: sin ninguno,
    dias_efectivos() usa la ventana entera."""
    corte = (NOW - timedelta(days=RECENT_DAYS)).strftime("%Y-%m-%d")
    for sku, por_dia in ventas_por_sku.items():
        info = STOCK_DAYS.get(sku)
        if not info or not info.get("deposito"):
            continue
        en_ventana = {f: n for f, n in por_dia.items() if f > DATE_FROM_STR}
        sin_foto = set(en_ventana) - info.get("fechas_deposito", set())
        total = sum(en_ventana.values())
        if not total or sum(en_ventana[f] for f in sin_foto) <= total * PARTE_VENTAS_SIN_FOTO:
            continue
        info["deposito"] += len(sin_foto)
        if info.get("deposito_7d"):
            info["deposito_7d"] += sum(1 for f in sin_foto if f > corte)


def vel_reciente(unidades, sku, destino, prod_days_active):
    """Ritmo diario de los últimos RECENT_DAYS días: unidades / días con stock de esa
    ventana (no se castiga con días en que no había nada para vender). Tope: antigüedad
    del producto. Sin ventas recientes devuelve 0 (el promedio manda)."""
    if not unidades:
        return 0
    base = min(RECENT_DAYS, prod_days_active)
    dias = dias_efectivos(sku, destino + "_7d", base)
    return unidades / dias if dias > 0 else 0


def dias_efectivos(sku, destino, base_days):
    """Divisor de la velocidad de venta: días en que HAY stock, no días desde
    que se creó el producto. Un producto creado hace 200 días que estuvo sin
    stock y reingresó hace 10, con 10 ventas, vende 1/día — no 10/60. Dividir
    por los días de vida del producto subestimaba la demanda de todo SKU que
    estuvo quebrado.

    Nunca supera `base_days` (ventana / antigüedad del producto). Sin historial
    del SKU, o sin ningún día con stock (p. ej. reingresó hoy después del
    snapshot de las 06:00), no se puede inferir nada y se usa `base_days`."""
    if base_days <= 0:
        return base_days
    n = STOCK_DAYS.get(sku, {}).get(destino)
    if not n:
        return base_days
    return max(1, min(base_days, n))


def dias_para_promedio(sku, destino, base_days, unidades):
    """Divisor del PROMEDIO de ventas: dias_efectivos() con piso de muestra mínima.
    Si hay pocos días con stock (< MIN_DIAS_MUESTRA) y pocas ventas (< MIN_UNIDADES_MUESTRA),
    sube a MIN_DIAS_MUESTRA, acotado por la antigüedad del producto (`base_days`).
    El ritmo de los últimos 7 días (vel_reciente) no se toca: un pico sigue viéndose."""
    dias = dias_efectivos(sku, destino, base_days)
    if base_days > 0 and dias < MIN_DIAS_MUESTRA and 0 < (unidades or 0) < MIN_UNIDADES_MUESTRA:
        return max(dias, min(MIN_DIAS_MUESTRA, base_days))
    return dias


# ─── PROVEEDORES ────────────────────────────────────────────────────────────
# Prioridad: 1) mapeo explícito SKU→Proveedor desde Google Sheets (o desde
#            repo_productos.proveedor_manual, override que aplican los jobs
#            después de llamar detect_supplier())
#            2) detección por keywords en nombre del producto (fallback)

SKU_SUPPLIER_MAP = {}  # poblado por load_supplier_map(), no al importar el módulo

_DEFAULT_SUPPLIERS_SHEET = (
    "https://docs.google.com/spreadsheets/d/"
    "1_BPBfZ-GdoHwL-vS2rdIfFpYGRdbhzsqNlFmJ1VwLMI"
    "/export?format=csv&gid=0"
)

SUPPLIER_KEYWORDS = [
    ("Home Concept",   ["home concept"]),
    ("Jean Cartier",   ["jean cartier"]),
    ("Franco Valente", ["franco valente"]),
    ("City Blanco",    ["city blanco"]),
    ("Alcoyana",       ["alcoyana"]),
    ("Palette",        ["palette"]),
    ("Sakura",         ["sakura"]),
    ("Guiwi",          ["guiwi"]),
    ("Pret",           ["pret a home", "pret"]),
]

SUPPLIER_OTHER = "Otros"

# El Google Sheet de proveedores tiene variantes de tipeo para el mismo
# proveedor real (ej. "Laffite" vs "Laffitte" — la correcta es con doble T).
# Se normalizan acá en vez de en la planilla para no depender de editarla.
SUPPLIER_ALIASES = {
    "Laffite": "Laffitte",
}

def _load_sku_supplier_map(url: str) -> dict:
    """Descarga el Google Sheet como CSV y devuelve {sku_upper: proveedor}."""
    mapping = {}
    try:
        r = requests.get(url, timeout=15)
        r.raise_for_status()
        reader = csv.DictReader(io.StringIO(r.text))
        for row in reader:
            sku = (row.get("SKU") or "").strip()
            proveedor = (row.get("Proveedor") or "").strip()
            if sku and proveedor:
                proveedor = proveedor.strip().title()
                mapping[sku.upper()] = SUPPLIER_ALIASES.get(proveedor, proveedor)
        print(f"  ✓ Mapeo SKU→Proveedor cargado: {len(mapping)} SKUs desde Google Sheets")
    except Exception as e:
        print(f"  ⚠ No se pudo cargar el sheet de proveedores ({e}). Se usará solo detección por keywords.")
    return mapping

def detect_supplier(product_name: str, sku: str = "") -> str:
    """Primero busca el SKU en el mapeo explícito; si no está, cae a keywords."""
    if sku:
        result = SKU_SUPPLIER_MAP.get(sku.upper())
        if result:
            return result
    name_lc = product_name.lower()
    for supplier, keywords in SUPPLIER_KEYWORDS:
        if any(kw in name_lc for kw in keywords):
            return supplier
    return SUPPLIER_OTHER

_ml_tokens = {}

def ml_ensure_token(key, cfg):
    if key in _ml_tokens:
        return _ml_tokens[key]
    token = cfg.get("access_token", "")
    refresh = cfg.get("refresh_token")
    if refresh:
        r = requests.post("https://api.mercadolibre.com/oauth/token", data={
            "grant_type":    "refresh_token",
            "client_id":     cfg["client_id"],
            "client_secret": cfg["client_secret"],
            "refresh_token": refresh,
        }, timeout=15)
        if r.status_code == 200:
            token = r.json()["access_token"]
            tnlog(f"✓ Token ML renovado para {cfg['label']}")
        else:
            tnlog(f"⚠ No se pudo renovar token ML {cfg['label']} (HTTP {r.status_code} {_motivo_oauth(r)})")
            respaldo = _token_de_la_base(cfg)
            if respaldo:
                token = respaldo
                tnlog(f"✓ {cfg['label']}: se usa la conexión de la misma cuenta guardada en la base")
            else:
                tnlog(f"⚠ {cfg['label']}: sin conexión de respaldo, usando el token guardado")
    _ml_tokens[key] = token
    return token


def _motivo_oauth(r):
    """Solo el código de error de Mercado Libre (ej. invalid_grant): el registro de Actions es público."""
    try:
        return re.sub(r"[^a-z_]", "", str(r.json().get("error") or ""))[:40]
    except Exception:
        return ""


def _token_de_la_base(cfg):
    """Permiso vigente de la MISMA cuenta de Mercado Libre en rev_revendedores (Pret y Laván están ahí, 'pausado'),
    o None. Es la cadena de permisos que mantienen al día las funciones de revendedores: se conectó con la app de Pret,
    por eso se renueva con las credenciales de ml_pret. ML cambia el permiso de renovación cada vez: el nuevo se guarda
    enseguida. Respaldo agregado el 28/12/2026, cuando venció el permiso propio de Casa Lavan."""
    from reposicion import db
    ahora = datetime.now(timezone.utc)
    vence = lambda f: datetime.fromisoformat(f["token_expires_at"].replace("Z", "+00:00"))
    try:
        config = db.load_config()
        def leer():
            return db.select_una(config, "rev_revendedores", {
                "ml_user_id": f"eq.{cfg['user_id']}", "select": "id,access_token,refresh_token,token_expires_at"})
        fila = leer()
        if not fila or not fila.get("access_token") or not fila.get("token_expires_at"):
            return None
        if vence(fila) - ahora > timedelta(minutes=30):       # que alcance para una corrida entera
            return fila["access_token"]
        app = config["channels"]["ml_pret"]
        r = requests.post("https://api.mercadolibre.com/oauth/token", data={
            "grant_type": "refresh_token", "client_id": app["client_id"], "client_secret": app["client_secret"],
            "refresh_token": fila["refresh_token"]}, timeout=15)
        if r.status_code == 200:
            t = r.json()
            db.patch(config, "rev_revendedores", {"id": f"eq.{fila['id']}"}, {
                "access_token": t["access_token"], "refresh_token": t["refresh_token"],
                "token_expires_at": (ahora + timedelta(seconds=t.get("expires_in", 21600))).isoformat(),
                "actualizado_at": ahora.isoformat()})
            return t["access_token"]
        fila = leer()                                         # otro proceso pudo renovarlo recién
        return fila["access_token"] if vence(fila) > ahora else None
    except Exception as e:
        tnlog(f"⚠ {cfg.get('label')}: no se pudo leer la conexión de respaldo ({type(e).__name__})")
        return None


class LecturaIncompleta(RuntimeError):
    """Mercado Libre no entregó todo lo pedido. Quien la reciba NO tiene que tomar lo que falta como stock 0."""


# Último motivo de falla de ml_get, para poder decir en el log POR QUÉ falló (antes devolvía None y nada más).
class _UltimoError(threading.local):
    motivo = None


ML_ULTIMO_ERROR = _UltimoError()

# Pedidos seguidos sin respuesta (cada uno con sus reintentos) a partir de los cuales se da por caído a Mercado Libre.
ML_CORTE_SEGUIDOS = 8


def ml_get(url, token, params=None, retries=5):
    """JSON de la respuesta, o None si no se pudo (el motivo queda en ML_ULTIMO_ERROR.motivo).

    Espera antes de reintentar ante CUALQUIER error pasajero. Hasta el 21/12/2026 solo esperaba con 429 y 500: con
    502/503/504/403 gastaba los 5 intentos seguidos, sin pausa, y desde el 15/12 se perdía un tercio del catálogo."""
    headers = {"Authorization": f"Bearer {token}"}
    ML_ULTIMO_ERROR.motivo = None
    for attempt in range(retries):
        try:
            r = requests.get(url, headers=headers, params=params, timeout=20)
            if r.status_code == 200:
                return r.json()
            ML_ULTIMO_ERROR.motivo = f"HTTP {r.status_code}"
            if r.status_code in (400, 401, 404, 410):  # 410 = Mercado Libre retiró esa consulta
                return None  # no es pasajero: reintentar da lo mismo
            espera = 5 if r.status_code == 429 else 3
        except requests.exceptions.Timeout:
            ML_ULTIMO_ERROR.motivo = "sin respuesta (timeout)"
            espera = 3
        except Exception as e:
            ML_ULTIMO_ERROR.motivo = type(e).__name__
            espera = 2
        if attempt < retries - 1:
            time.sleep(espera * (attempt + 1))
    return None

def tn_headers(cfg):
    return {
        "Authentication": f"bearer {cfg['access_token']}",
        "User-Agent":     "EcommerceBi (bi@pretahome.com)",
    }

def tn_get_orders(cfg):
    base = f"https://api.tiendanube.com/v1/{cfg['store_id']}"
    orders, page = [], 1
    TN_TIMEOUT = 60
    TN_RETRIES = 4
    while True:
        r = None
        for attempt in range(TN_RETRIES):
            try:
                r = requests.get(f"{base}/orders", headers=tn_headers(cfg), params={
                    "per_page": 200, "page": page,
                    "created_at_min": DATE_FROM_ISO,
                    "fields": "id,created_at,status,payment_status,products",
                }, timeout=TN_TIMEOUT)
                break
            except requests.exceptions.Timeout:
                if attempt < TN_RETRIES - 1:
                    tnlog(f"  ↩ TN orders timeout page {page} [{cfg['label']}], reintentando "
                          f"({attempt + 1}/{TN_RETRIES})...")
                    time.sleep(3 * (attempt + 1))
                    continue
                tnlog(f"⚠ TN orders timeout definitivo page {page} [{cfg['label']}], "
                      f"me quedo con {len(orders)} ordenes ya traidas.")
                return orders
        if r.status_code == 429:
            time.sleep(3)
            continue
        if r.status_code == 422:
            tnlog(f"  ! TN orders 422 en page={page} [{cfg['label']}] (limite de paginacion), "
                  f"cortando con {len(orders)} ordenes acumuladas.")
            break
        if r.status_code != 200:
            tnlog(f"⚠ TN orders error {r.status_code} [{cfg['label']}]: {r.text[:300]}")
            break
        batch = r.json()
        if not batch:
            break
        for o in batch:
            if o.get("payment_status") in ("paid", "authorized") and o.get("status") != "cancelled":
                orders.append(o)
        if len(batch) < 200:
            break
        page += 1
        time.sleep(0.5)
    return orders

def tn_get_products(cfg):
    base = f"https://api.tiendanube.com/v1/{cfg['store_id']}"
    products, page = [], 1
    while True:
        r = requests.get(f"{base}/products", headers=tn_headers(cfg), params={
            "per_page": 200, "page": page,
        }, timeout=30)
        if r.status_code != 200:
            tnlog(f"⚠ TN products error {r.status_code} [{cfg['label']}]: {r.text[:200]}")
            break
        batch = r.json()
        if not batch:
            break
        products.extend(batch)
        tnlog(f"  TN products page {page}: {len(batch)} productos [{cfg['label']}]")
        if len(batch) < 200:
            break
        page += 1
        time.sleep(0.5)
    return products

def parse_tn_sales(orders):
    """Returns (sales_total, sales_first_half, sales_second_half) dicts keyed by sku."""
    mid = DATE_FROM + (NOW - DATE_FROM) / 2
    sales_total  = defaultdict(int)
    sales_first  = defaultdict(int)
    sales_second = defaultdict(int)
    for o in orders:
        try:
            order_date = datetime.fromisoformat(
                o.get("created_at", "").replace("Z", "+00:00")
            )
        except Exception:
            order_date = NOW
        for item in o.get("products", []):
            sku = str(item.get("sku") or item.get("variant_id") or "")
            qty = item.get("quantity", 1)
            if sku:
                sales_total[sku]  += qty
                if order_date < mid:
                    sales_first[sku]  += qty
                else:
                    sales_second[sku] += qty
    return sales_total, sales_first, sales_second

def ml_get_orders(key, cfg):
    token   = ml_ensure_token(key, cfg)
    user_id = cfg["user_id"]
    label   = cfg["label"]

    CHUNK_DAYS = 7
    ML_MAX     = 10000
    all_orders = []
    chunk_start = DATE_FROM

    while chunk_start < NOW:
        chunk_end = min(chunk_start + timedelta(days=CHUNK_DAYS), NOW)
        date_from_str = chunk_start.strftime("%Y-%m-%dT%H:%M:%S.000-00:00")
        date_to_str   = chunk_end.strftime("%Y-%m-%dT%H:%M:%S.000-00:00")

        probe = ml_get("https://api.mercadolibre.com/orders/search", token, params={
            "seller": user_id, "order.status": "paid",
            "order.date_created.from": date_from_str,
            "order.date_created.to":   date_to_str,
            "sort": "date_asc", "offset": 0, "limit": 1,
        })
        if not probe:
            chunk_start = chunk_end
            continue

        chunk_total = probe.get("paging", {}).get("total", 0)

        if chunk_total > ML_MAX:
            tnlog(f"  ⚠ {label}: chunk {chunk_start.strftime('%d/%m')}→{chunk_end.strftime('%d/%m')} tiene {chunk_total} órdenes, subdividiendo...")
            CHUNK_DAYS = max(1, CHUNK_DAYS // 2)
            continue

        MAX_CHUNK_RETRIES = 3
        for chunk_attempt in range(MAX_CHUNK_RETRIES):
            offset, limit = 0, 50
            chunk_orders = []
            chunk_ok = True
            while offset < chunk_total:
                data = ml_get("https://api.mercadolibre.com/orders/search", token, params={
                    "seller": user_id, "order.status": "paid",
                    "order.date_created.from": date_from_str,
                    "order.date_created.to":   date_to_str,
                    "sort": "date_asc", "offset": offset, "limit": limit,
                })
                if not data:
                    chunk_ok = False
                    break
                batch = data.get("results", [])
                if not batch:
                    break
                chunk_orders.extend(batch)
                if len(batch) < limit:
                    break
                offset += limit
                time.sleep(0.35)

            recovered = len(chunk_orders)
            if chunk_ok and recovered >= chunk_total * 0.98:
                break
            else:
                if chunk_attempt < MAX_CHUNK_RETRIES - 1:
                    tnlog(f"  ↩ {label}: chunk incompleto ({recovered}/{chunk_total}), reintentando...")
                    time.sleep(5)
                else:
                    tnlog(f"  ⚠ {label}: chunk incompleto tras {MAX_CHUNK_RETRIES} intentos ({recovered}/{chunk_total})")

        all_orders.extend(chunk_orders)
        tnlog(f"  ✓ {label}: {chunk_start.strftime('%d/%m')}→{chunk_end.strftime('%d/%m')} — {len(chunk_orders)}/{chunk_total} órdenes")
        chunk_start = chunk_end
        time.sleep(0.3)

    tnlog(f"  ✓ {label}: TOTAL {len(all_orders)} órdenes recuperadas en {DAYS} días")
    return all_orders, token

def parse_ml_sales(orders):
    """Returns (sales_total, sales_first_half, sales_second_half) dicts.

    Key strategy (fixes double-count bug):
    - Si el item tiene seller_sku → guardar SOLO como ("sku", sku)
    - Si NO tiene seller_sku    → guardar como ("id", item_id) para resolver después
    Nunca guardar ambos para el mismo item.
    """
    mid = DATE_FROM + (NOW - DATE_FROM) / 2
    sales_total  = defaultdict(int)
    sales_first  = defaultdict(int)
    sales_second = defaultdict(int)

    for o in orders:
        try:
            order_date = datetime.fromisoformat(
                o.get("date_created", "").replace("Z", "+00:00")
            )
        except Exception:
            order_date = NOW

        for item in o.get("order_items", []):
            item_obj = item.get("item", {})
            item_id  = str(item_obj.get("id", ""))
            # ML puede devolver el SKU en seller_sku o seller_custom_field
            sku = str(item_obj.get("seller_sku") or item_obj.get("seller_custom_field") or "").strip()
            qty = item.get("quantity", 1)

            # Usar SKU si existe, si no usar id (se resolverá a SKU más tarde via catálogo)
            if sku:
                key = ("sku", sku)
            elif item_id:
                key = ("id", item_id)
            else:
                continue  # sin identificador, ignorar

            sales_total[key] += qty
            if order_date < mid:
                sales_first[key]  += qty
            else:
                sales_second[key] += qty

    return sales_total, sales_first, sales_second

# ─── APLANADO DE ÓRDENES PARA PERSISTIR (dataset de ventas incremental) ────────
# Estas dos funciones son las únicas piezas nuevas para el dataset de ventas
# persistente — convierten órdenes ya bajadas en vivo a líneas planas para
# guardar en repo_ventas_items. NO tocan parse_tn_sales/parse_ml_sales/
# ml_sales_full_split/build_rows: reposicion/jobs/weekly_calc.py reconstruye
# "órdenes falsas" con la misma forma exacta que esas funciones ya esperan
# (ver fake_tn_orders_from_rows/fake_ml_orders_from_rows ahí), así que la
# lógica de negocio de ventas sigue siendo exactamente la misma tanto si el
# dato viene de la API en vivo como de la tabla persistida.

def _numero(v):
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0

def tn_orders_to_lines(orders):
    """Aplana órdenes de Tiendanube a líneas {order_id, sku, cantidad, fecha,
    creado_at, precio_unit, comision_unit, pago} para persistir en
    repo_ventas_items. Los descuentos de la orden (cupón, transferencia) se
    reparten en proporción al precio de cada producto; el envío no cuenta."""
    lines = []
    for o in orders:
        order_id = str(o.get("id", ""))
        if not order_id:
            continue
        try:
            creado_at = datetime.fromisoformat(o.get("created_at", "").replace("Z", "+00:00"))
        except Exception:
            continue
        subtotal, descuento = _numero(o.get("subtotal")), _numero(o.get("discount"))
        factor = max(0.0, 1 - descuento / subtotal) if subtotal > 0 else 1.0
        pago = "transferencia" if _numero(o.get("discount_gateway")) > 0 else "tarjeta"
        for item in o.get("products", []):
            sku = str(item.get("sku") or item.get("variant_id") or "")
            if not sku:
                continue
            lines.append({
                "order_id": order_id,
                "item_id": "",
                "sku": sku,
                "cantidad": item.get("quantity", 1),
                "fecha": creado_at.date().isoformat(),
                "creado_at": creado_at.isoformat(),
                "precio_unit": round(_numero(item.get("price")) * factor, 2) if item.get("price") is not None else None,
                "comision_unit": None,
                "pago": pago,
                "envio_id": None,
            })
    return lines

def ml_orders_to_lines(orders, item_details=None):
    """Aplana órdenes de ML a líneas {order_id, item_id, sku, cantidad, fecha,
    creado_at}. Si el order_item no trae seller_sku (común en Full), intenta
    resolver contra item_details ya bajado ese mismo día (mismo criterio que
    ml_item_sku) — evita una llamada extra a la API solo para esto."""
    item_details = item_details or {}
    lines = []
    for o in orders:
        order_id = str(o.get("id", ""))
        if not order_id:
            continue
        try:
            creado_at = datetime.fromisoformat(o.get("date_created", "").replace("Z", "+00:00"))
        except Exception:
            continue
        for item in o.get("order_items", []):
            item_obj = item.get("item", {})
            item_id = str(item_obj.get("id", ""))
            sku = str(item_obj.get("seller_sku") or item_obj.get("seller_custom_field") or "").strip()
            if not sku and item_id in item_details:
                sku = ml_item_sku(item_details[item_id])
            lines.append({
                "order_id": order_id,
                "item_id": item_id,
                "sku": sku,
                "cantidad": item.get("quantity", 1),
                "fecha": creado_at.date().isoformat(),
                "creado_at": creado_at.isoformat(),
                "precio_unit": item.get("unit_price"),
                "comision_unit": item.get("sale_fee"),
                "pago": None,
                "envio_id": str((o.get("shipping") or {}).get("id") or "") or None,
            })
    return lines

def ml_get_all_items(key, cfg):
    """Catálogo completo de un canal ML. Usa paginación scroll (sin techo,
    ver ml_scroll_item_ids) en vez de offset — la paginación por offset de
    la API de ML se corta alrededor de las 1000 publicaciones, lo que dejaba
    afuera del cálculo de Full a cualquier catálogo más grande que eso."""
    token   = ml_ensure_token(key, cfg)
    user_id = cfg["user_id"]
    return ml_catalogo_completo(token, user_id)

# Parte del catálogo que puede faltar sin descartar la lectura (alguna publicación puntual que ML no entrega).
MAX_SIN_LEER = 0.005


def ml_catalogo_completo(token, user_id, no_leidas=None):
    """Detalle de TODAS las publicaciones activas. Si falta más de MAX_SIN_LEER levanta LecturaIncompleta: es
    preferible quedarse con el dato anterior a marcar en 0 lo que no se pudo leer. Las pocas que falten por debajo
    de ese límite quedan en la lista `no_leidas`."""
    item_ids = ml_scroll_item_ids(token, user_id)
    no_leidas = [] if no_leidas is None else no_leidas
    details = ml_items_by_ids(token, item_ids, no_leidas)
    if len(no_leidas) > len(item_ids) * MAX_SIN_LEER:
        raise LecturaIncompleta(f"faltó leer {len(no_leidas)} de {len(item_ids)} publicaciones")
    return details

def ml_item_sku(body):
    sku = str(body.get("seller_custom_field") or body.get("seller_sku") or "").strip()
    if sku:
        return sku
    # Mismo caso que en ml_stock_by_sku: algunas publicaciones (típicamente
    # Full) solo traen el SKU en attributes/SELLER_SKU, no en los campos
    # clásicos — requiere include_attributes=all en la llamada a /items.
    for attr in (body.get("attributes") or []):
        if attr.get("id") == "SELLER_SKU":
            return str(attr.get("value_name") or "").strip()
    return ""

def ml_stock_by_sku(item_details):
    """A partir del mismo /items ya obtenido (sin llamadas nuevas), separa el
    available_quantity de cada publicación en Full (logistic_type=='fulfillment')
    vs no-Full, agregado por SKU. Devuelve (stock_full, stock_nofull).

    Un mismo inventory_id (pool físico real en el depósito Full) puede estar
    vinculado a varias publicaciones/variaciones distintas (ej. el mismo
    producto publicado en más de una categoría) — sumar available_quantity de
    cada una sin deduplicar infla el stock Full varias veces (confirmado con
    datos reales: 31.643 sumadas vs 14.268 reales). Se cuenta cada
    inventory_id una sola vez.

    Publicaciones con logistic_type=='fulfillment' pero SIN inventory_id NO
    se cuentan como stock Full: no tienen pool propio en Full y ML les
    informa en available_quantity el stock del depósito del vendedor, así
    que sumarlas infla el Full (auditoría 2026-11-04: 399 publicaciones
    aportaban 5.312 u. falsas en ML Pret; ej. PRET220-CBONATURAL daba 696 =
    6 pubs x 116 de depósito, contra 0 real en el panel de ML). Contando solo
    pools con inventory_id el total dio 13.080 vs 13.113 en el panel de Full."""
    stock_full   = defaultdict(int)
    stock_nofull = defaultdict(int)
    seen_inventory_ids = set()
    for body in item_details.values():
        is_full = (body.get("shipping") or {}).get("logistic_type") == "fulfillment"
        variations = body.get("variations") or []
        if variations:
            for v in variations:
                sku = str(v.get("seller_sku") or v.get("seller_custom_field") or "").strip()
                if not sku:
                    for attr in (v.get("attribute_combinations") or []):
                        if attr.get("id") == "SELLER_SKU":
                            sku = str(attr.get("value_name") or "").strip()
                            break
                if not sku:
                    # Publicaciones Full: el SKU del vendedor no está en
                    # attribute_combinations sino en attributes (variation-level),
                    # y solo viene poblado si se pide con include_attributes=all
                    # (ver ml_items_by_ids). Sin este fallback, ml_stock_by_sku()
                    # descartaba TODO el stock Full silenciosamente.
                    for attr in (v.get("attributes") or []):
                        if attr.get("id") == "SELLER_SKU":
                            sku = str(attr.get("value_name") or "").strip()
                            break
                if not sku:
                    continue
                qty = v.get("available_quantity", 0) or 0
                inventory_id = v.get("inventory_id")
                if is_full:
                    # Publicación Full sin inventory_id = sin pool propio en
                    # Full; su available_quantity es stock del depósito del
                    # vendedor, no stock Full (ver docstring).
                    if not inventory_id or inventory_id in seen_inventory_ids:
                        continue
                    seen_inventory_ids.add(inventory_id)
                (stock_full if is_full else stock_nofull)[sku] += qty
        else:
            sku = ml_item_sku(body)
            if not sku:
                continue
            qty = body.get("available_quantity", 0) or 0
            inventory_id = body.get("inventory_id")
            if is_full:
                if not inventory_id or inventory_id in seen_inventory_ids:
                    continue
                seen_inventory_ids.add(inventory_id)
            (stock_full if is_full else stock_nofull)[sku] += qty
    return stock_full, stock_nofull

def _ml_full_inventory_ids(item_details):
    """Set de inventory_id únicos usados por publicaciones/variaciones Full en
    item_details — mismo criterio de detección que ml_stock_by_sku()."""
    ids = set()
    for body in item_details.values():
        is_full = (body.get("shipping") or {}).get("logistic_type") == "fulfillment"
        if not is_full:
            continue
        variations = body.get("variations") or []
        if variations:
            for v in variations:
                inv = v.get("inventory_id")
                if inv:
                    ids.add(inv)
        else:
            inv = body.get("inventory_id")
            if inv:
                ids.add(inv)
    return ids

def ml_full_pools(item_details):
    """{inventory_id: sku} de los depósitos Full que cuenta ml_stock_by_sku(): mismos SKU y misma deduplicación.

    Para cada pool arma una publicación con ese solo pool y le pregunta el SKU a ml_stock_by_sku(), así los dos
    criterios no se pueden separar."""
    pools = {}
    for body in item_details.values():
        for v in body.get("variations") or [None]:
            inv = (v or body).get("inventory_id")
            if not inv or inv in pools:
                continue
            uno = {**body, "variations": [{**v, "available_quantity": 1}]} if v else {**body, "available_quantity": 1}
            full, _ = ml_stock_by_sku({"x": uno})
            for sku in full:
                pools[inv] = sku
    return pools


def ml_inventory_quantities(token, inventory_ids, sin_leer=None):
    """Cantidad real de cada pool Full vía /inventories/{id}/stock/fulfillment.
    No existe endpoint bulk — una llamada por inventory_id.

    Necesario porque available_quantity en /items (lo que usa ml_stock_by_sku)
    puede quedar desactualizado para publicaciones Full: bajas de stock ya
    despachadas en el depósito Full a veces no se reflejan ahí, mientras que
    este endpoint específico de inventario sí (confirmado en auditoría
    2026-08-20: sobre una muestra de 120 pools, 22 estaban desactualizados,
    siempre de más — nunca de menos — ej. GAKN14552 reportaba 195 en /items
    contra 0 real)."""
    quantities = {}
    no_disponible = defaultdict(int)
    fallas, seguidos = defaultdict(int), 0
    for inv_id in inventory_ids:
        data = ml_get(f"https://api.mercadolibre.com/inventories/{inv_id}/stock/fulfillment", token)
        if data is not None:
            seguidos = 0
            quantities[inv_id] = data.get("available_quantity", 0) or 0
            for d in data.get("not_available_detail") or []:
                no_disponible[str(d.get("status"))] += d.get("quantity") or 0
        else:
            fallas[ML_ULTIMO_ERROR.motivo] += 1
            if sin_leer is not None and ML_ULTIMO_ERROR.motivo != "HTTP 404":  # 404 = ese depósito ya no existe
                sin_leer.append(inv_id)
            seguidos = 0 if ML_ULTIMO_ERROR.motivo == "HTTP 404" else seguidos + 1
            if seguidos >= ML_CORTE_SEGUIDOS:
                raise LecturaIncompleta(f"los depósitos Full no responden {dict(fallas)}")
            continue
        time.sleep(0.1)
    if fallas:
        tnlog(f"  ⚠ {sum(fallas.values())} de {len(inventory_ids)} depósitos Full sin leer {dict(fallas)}: "
              "queda el dato de la publicación")
    # Solo informativo (todavía no se resta de la sugerencia): para saber qué informa ML de lo que no está disponible.
    tnlog("  Full no disponible según ML, en unidades: "
          + (", ".join(f"{k}={v}" for k, v in sorted(no_disponible.items())) or "sin detalle"))
    return quantities

def ml_refresh_full_quantities(token, item_details):
    """Sobrescribe available_quantity de las publicaciones/variaciones Full en
    item_details con el valor real de ml_inventory_quantities() — ver ahí el
    motivo. Muta item_details in-place; publicaciones sin inventory_id o
    no-Full quedan intactas. Si una consulta puntual falla, se deja el valor
    de /items sin tocar (no se asume 0 por un error de red)."""
    inventory_ids = _ml_full_inventory_ids(item_details)
    if not inventory_ids:
        return
    quantities = ml_inventory_quantities(token, inventory_ids)
    for body in item_details.values():
        is_full = (body.get("shipping") or {}).get("logistic_type") == "fulfillment"
        if not is_full:
            continue
        variations = body.get("variations") or []
        if variations:
            for v in variations:
                inv = v.get("inventory_id")
                if inv in quantities:
                    v["available_quantity"] = quantities[inv]
        else:
            inv = body.get("inventory_id")
            if inv in quantities:
                body["available_quantity"] = quantities[inv]

def ml_sales_full_split(orders, item_details):
    """Separa las ventas de `orders` en Full vs no-Full según el logistic_type
    ACTUAL de la publicación (foto de hoy, no histórico exacto). Usa el mismo
    item_details ya obtenido — sin llamadas nuevas a la API."""
    logistic_by_id = {
        item_id: (body.get("shipping") or {}).get("logistic_type", "")
        for item_id, body in item_details.items()
    }
    id_to_sku = {item_id: ml_item_sku(body) for item_id, body in item_details.items()}

    sales_full   = defaultdict(int)
    sales_nofull = defaultdict(int)
    for o in orders:
        for item in o.get("order_items", []):
            item_obj = item.get("item", {})
            item_id  = str(item_obj.get("id", ""))
            sku = str(item_obj.get("seller_sku") or item_obj.get("seller_custom_field") or "").strip()
            if not sku:
                sku = id_to_sku.get(item_id, "")
            if not sku:
                continue
            qty = item.get("quantity", 1)
            is_full = logistic_by_id.get(item_id) == "fulfillment"
            (sales_full if is_full else sales_nofull)[sku] += qty
    return sales_full, sales_nofull

def skus_full_sin_stock(orders, item_details, pool):
    """SKUs con alguna venta clasificada como Full en un día en que el pool
    `pool` ("full_pret" / "full_lavan") no tenía stock (ni ese día, ni el
    anterior, ni el siguiente: el snapshot es una foto por día).

    ml_sales_full_split() clasifica por el logistic_type ACTUAL de la
    publicación: cuando una publicación pasa a Full, sus ventas anteriores
    (despachadas desde depósito) quedan como "Full". Dividirlas solo por los
    días con stock en Full infla la velocidad (caso real 2026-11-26
    PH-FUN-A-LIN1VERDECLARO: 20 ventas desde depósito / 1 día en Full → pedía
    enviar 580). Para estos SKUs la velocidad Full se divide por los días con
    stock para vender (depósito o Full). SKUs sin historial de stock no se marcan."""
    por_fecha = defaultdict(list)
    for o in orders:
        por_fecha[str(o.get("date_created", ""))[:10]].append(o)
    marcados = set()
    for fecha, del_dia in por_fecha.items():
        try:
            dia = datetime.strptime(fecha, "%Y-%m-%d")
        except ValueError:
            continue
        vecinos = {(dia + timedelta(days=k)).strftime("%Y-%m-%d") for k in (-1, 0, 1)}
        vendidos_full, _ = ml_sales_full_split(del_dia, item_details)
        for sku in vendidos_full:
            info = STOCK_DAYS.get(sku)
            if info is not None and not (info.get("fechas_" + pool, set()) & vecinos):
                marcados.add(sku)
    return marcados

def worker_tn(key, cfg):
    label = cfg["label"]
    try:
        tnlog(f"→ {label}: obteniendo órdenes...")
        orders = tn_get_orders(cfg)
        tnlog(f"✓ {label}: {len(orders)} órdenes obtenidas")
        tnlog(f"→ {label}: obteniendo productos...")
        products = tn_get_products(cfg)
        tnlog(f"✓ {label}: {len(products)} productos obtenidos")
        sales_total, sales_first, sales_second = parse_tn_sales(orders)
        tnlog(f"✓ {label}: {len(sales_total)} SKUs con ventas")
        results[key] = {
            "orders": orders,
            "products": products,
            "sales": sales_total,
            "sales_first": sales_first,
            "sales_second": sales_second,
        }
        tnlog(f"✓ {label}: COMPLETO — {len(orders)} órdenes | {len(products)} productos | {len(sales_total)} SKUs con ventas")
    except Exception as e:
        import traceback
        fetch_errors[key] = str(e)
        results[key] = {"orders": [], "products": [], "sales": {},
                        "sales_first": {}, "sales_second": {}}
        tnlog(f"✗ {label}: ERROR — {e}")
        tnlog(f"  Traceback: {traceback.format_exc()}")

def worker_ml(key, cfg):
    label = cfg["label"]
    try:
        tnlog(f"→ {label}: obteniendo órdenes...")
        orders, token = ml_get_orders(key, cfg)
        sales_total, sales_first, sales_second = parse_ml_sales(orders)
        tnlog(f"→ {label}: obteniendo catálogo ML...")
        item_details = ml_get_all_items(key, cfg)
        results[key] = {
            "orders": orders,
            "sales": sales_total,
            "sales_first": sales_first,
            "sales_second": sales_second,
            "item_details": item_details,
        }
        tnlog(f"✓ {label}: {len(orders)} órdenes | {len(item_details)} items en catálogo")
    except Exception as e:
        fetch_errors[key] = str(e)
        results[key] = {"orders": [], "sales": defaultdict(int),
                        "sales_first": defaultdict(int), "sales_second": defaultdict(int),
                        "item_details": {}}
        tnlog(f"✗ {label}: {e}")

def get_name(product):
    n = product.get("name", {})
    if isinstance(n, dict):
        return n.get("es") or n.get("en") or next(iter(n.values()), "")
    return str(n)

def days_active(created_at_str):
    try:
        created = datetime.fromisoformat(created_at_str.replace("Z", "+00:00"))
        if created > NOW:
            return 0
        active_from = max(created, DATE_FROM)
        return max(1, (NOW - active_from).days)
    except Exception:
        return DAYS

def calc_trend(sold_first, sold_second, active_days):
    """Returns (trend_label, trend_pct) comparing 2nd half vs 1st half velocity."""
    half = max(active_days / 2, 1)
    vel1 = sold_first  / half
    vel2 = sold_second / half
    if vel1 == 0 and vel2 == 0:
        return "—", None
    if vel1 == 0:
        return "🚀 Nueva", None
    pct = round((vel2 - vel1) / vel1 * 100, 1)
    if pct >= 20:
        label = f"↑ +{pct:.0f}%"
    elif pct <= -20:
        label = f"↓ {pct:.0f}%"
    else:
        label = f"→ {pct:+.0f}%"
    return label, pct

def fecha_quiebre_str(dias):
    """Fecha estimada de quiebre a `dias` de hoy. Un stock cargado con un valor
    absurdo en Tiendanube/ML (ej. 9999999) con velocidad mínima da una fecha
    fuera del rango de datetime — sin fecha en ese caso, en vez de romper la
    corrida entera."""
    try:
        return (NOW + timedelta(days=dias)).strftime("%d/%m/%Y")
    except OverflowError:
        return "—"

def units_to_order(stock, vel_diaria, coverage=None):
    """Units needed to reach `coverage` days of stock at current velocity.

    `coverage=None` lee COVERAGE_DAYS al momento de la llamada (no al definir
    la función) para que configure(coverage_days=...) surta efecto incluso
    llamado después de importar el módulo — a diferencia de un default de
    parámetro fijo, que en Python se evalúa una sola vez al cargar el módulo."""
    if coverage is None:
        coverage = COVERAGE_DAYS
    target = vel_diaria * coverage
    need   = max(0, round(target - stock))
    return need

def build_rows(results):
    tn_pret_products  = results.get("tn_pret", {}).get("products", [])
    tn_lavan_products = results.get("tn_lavan", {}).get("products", [])

    tn_pret_sales    = results.get("tn_pret", {}).get("sales", {})
    tn_lavan_sales   = results.get("tn_lavan", {}).get("sales", {})
    tn_pret_first    = results.get("tn_pret", {}).get("sales_first", {})
    tn_pret_second   = results.get("tn_pret", {}).get("sales_second", {})
    tn_lavan_first   = results.get("tn_lavan", {}).get("sales_first", {})
    tn_lavan_second  = results.get("tn_lavan", {}).get("sales_second", {})

    ml_pret_sales    = results.get("ml_pret", {}).get("sales", defaultdict(int))
    ml_lavan_sales   = results.get("ml_lavan", {}).get("sales", defaultdict(int))
    ml_pret_first    = results.get("ml_pret", {}).get("sales_first", defaultdict(int))
    ml_pret_second   = results.get("ml_pret", {}).get("sales_second", defaultdict(int))
    ml_lavan_first   = results.get("ml_lavan", {}).get("sales_first", defaultdict(int))
    ml_lavan_second  = results.get("ml_lavan", {}).get("sales_second", defaultdict(int))

    # Ventas de los revendedores: salen del mismo depósito, así que son demanda de Depósito
    # (las arma weekly_calc desde rev_ordenes; sin la clave quedan en 0).
    rev = results.get("revendedores", {})
    rev_sales, rev_recent = rev.get("sales", {}), rev.get("sales_recent", {})
    rev_first, rev_second = rev.get("sales_first", {}), rev.get("sales_second", {})

    ml_pret_items    = results.get("ml_pret", {}).get("item_details", {})
    ml_lavan_items   = results.get("ml_lavan", {}).get("item_details", {})

    # ── Stock y ventas ML Full vs no-Full (mismo /items ya obtenido, sin llamadas nuevas)
    # Nota: el stock Full de cada cuenta ML es un pool separado (no se comparte
    # entre marcas), así que a propósito NO se combina ml_pret_stock_full con
    # ml_lavan_stock_full — full_metrics() más abajo usa cada uno por separado.
    ml_pret_stock_full,  ml_pret_stock_nofull  = ml_stock_by_sku(ml_pret_items)
    ml_lavan_stock_full, ml_lavan_stock_nofull = ml_stock_by_sku(ml_lavan_items)

    ml_pret_sales_full,  ml_pret_sales_nofull  = ml_sales_full_split(results.get("ml_pret",  {}).get("orders", []), ml_pret_items)
    ml_lavan_sales_full, ml_lavan_sales_nofull = ml_sales_full_split(results.get("ml_lavan", {}).get("orders", []), ml_lavan_items)
    sales_full_by_sku = defaultdict(int)
    for d in (ml_pret_sales_full, ml_lavan_sales_full):
        for sku, qty in d.items():
            sales_full_by_sku[sku] += qty

    # ── Ventas de los últimos RECENT_DAYS días (para el ritmo reciente). weekly_calc arma
    # `sales_recent` (TN) y `orders_recent` (ML) filtrando las MISMAS órdenes; la separación
    # Full / no-Full reusa ml_sales_full_split tal cual. Sin esas claves (ej. generar_reporte.py)
    # queda vacío y manda el promedio, como antes.
    tn_pret_recent   = results.get("tn_pret", {}).get("sales_recent", {})
    tn_lavan_recent  = results.get("tn_lavan", {}).get("sales_recent", {})
    ml_pret_rec_full,  ml_pret_rec_nofull  = ml_sales_full_split(results.get("ml_pret",  {}).get("orders_recent", []), ml_pret_items)
    ml_lavan_rec_full, ml_lavan_rec_nofull = ml_sales_full_split(results.get("ml_lavan", {}).get("orders_recent", []), ml_lavan_items)
    rec_full_by_sku = defaultdict(int)
    for d in (ml_pret_rec_full, ml_lavan_rec_full):
        for sku, qty in d.items():
            rec_full_by_sku[sku] += qty

    # SKUs cuyas ventas "Full" incluyen ventas hechas sin stock en Full (ver skus_full_sin_stock).
    sin_stock_full = {
        marca: skus_full_sin_stock(results.get(canal, {}).get("orders", []), items, f"full_{marca.lower()}")
        for marca, canal, items in (("Pret", "ml_pret", ml_pret_items), ("Lavan", "ml_lavan", ml_lavan_items))
    }

    # Full pasa a ser un canal más (como ML Pret/ML Lavan/TN Pret/TN Lavan), así que
    # las ventas "ML Pret"/"ML Lavan" de acá en más son SOLO no-Full — sin esto se
    # contarían dos veces (una en el canal ML de origen, otra en "Full").
    ml_pret_by_sku  = ml_pret_sales_nofull
    ml_lavan_by_sku = ml_lavan_sales_nofull

    # {sku: (unidades en ML en los últimos DIAS_TOPE_FULL días, días desde la primera de esas ventas)} por cuenta.
    # Lo arma weekly_calc. Sin la clave (generar_reporte.py, tests) no se aplica tope.
    ventas_largas = {"Pret": results.get("ml_pret", {}).get("ventas_largas"),
                     "Lavan": results.get("ml_lavan", {}).get("ventas_largas")}

    def full_metrics_marca(sku, stock_full, active_days, prefix, ventas_dict, recientes_dict=None, edad=None):
        """Devuelve el dict de columnas Full de UNA sola marca (Pret o Lavan).

        El stock Full de cada cuenta ML es un pool separado que Mercado Libre
        NO comparte entre marcas — a diferencia del depósito (que sí es un
        único stock compartido entre canales). Calcular días-para-quiebre o
        "a reponer" con stock combinado de las dos marcas puede esconder que
        una está por quebrar mientras la otra tiene de sobra, o generar una
        sugerencia de reposición que no dice a qué cuenta ML hay que mandar
        la mercadería. Por eso stock y velocidad van siempre de la mano de
        SU PROPIA marca, nunca mezclados."""
        ventas_full = ventas_dict.get(sku, 0)
        # Días con stock en ESTE pool Full (cada marca tiene el suyo), no días de vida.
        dias_vida = active_days
        # Excepción: si hubo ventas "Full" sin stock en Full, la demanda se mide sobre los días
        # con stock para vender (depósito o Full) — numerador y divisor tienen que coincidir.
        pool = ("vendible_" if sku in sin_stock_full[prefix] else "full_") + prefix.lower()
        dias_prom_full   = dias_para_promedio(sku, pool, dias_vida, ventas_full)
        vel_full_prom    = ventas_full / dias_prom_full if dias_prom_full > 0 else 0
        # Velocidad = el mayor entre el promedio (días con stock) y el ritmo de los últimos 7 días.
        vel_full_rec     = vel_reciente((recientes_dict or {}).get(sku, 0), sku, pool, dias_vida)
        vel_full_diaria  = round(combinar_velocidad(vel_full_prom, vel_full_rec), 4)
        vel_full_semanal = round(vel_full_diaria * 7, 2)

        if vel_full_diaria > 0:
            dias_q_full = int(stock_full / vel_full_diaria)
            fecha_q_full = fecha_quiebre_str(dias_q_full)
        else:
            dias_q_full, fecha_q_full = 9999, "—"

        if ventas_full == 0 and stock_full == 0:
            alerta_full = f"⚫ Sin datos Full {prefix}"
        elif ventas_full == 0:
            alerta_full = f"⚫ Sin ventas Full {prefix}"
        elif stock_full == 0 and vel_full_semanal >= 1:
            alerta_full = f"🔴 SIN STOCK FULL {prefix}"
        elif dias_q_full < 14:
            alerta_full = f"🔴 CRÍTICO FULL {prefix}"
        elif dias_q_full < 30:
            alerta_full = f"🟡 BAJO FULL {prefix}"
        else:
            alerta_full = f"🟢 OK FULL {prefix}"

        sin_tope = units_to_order(stock_full, vel_full_diaria) if vel_full_diaria > 0 else 0
        a_enviar_full = sin_tope
        largas = ventas_largas[prefix]
        if largas is not None and sin_tope:
            unidades, desde_primera = largas.get(sku, (0, 0))
            # La primera venta vale como antigüedad: un producto recreado en Tiendanube no es nuevo.
            edad_real = max(edad or DIAS_TOPE_FULL, desde_primera)
            a_enviar_full = min(sin_tope, tope_full(stock_full, ventas_full, unidades, edad_real))

        return {
            f"Unid. Full {prefix}":          ventas_full,
            f"Stock Full {prefix}":          stock_full,
            f"Vel. Full {prefix} (diaria)":  vel_full_diaria,
            f"Vel. Full {prefix} (semanal)": vel_full_semanal,
            f"Días quiebre Full {prefix}":   dias_q_full if dias_q_full < 9999 else "—",
            f"Fecha quiebre Full {prefix}":  fecha_q_full,
            f"Alerta Full {prefix}":         alerta_full,
            f"A enviar Full {prefix} (uds)": a_enviar_full,
            f"A enviar Full {prefix} sin tope (uds)": sin_tope,
        }

    def full_metrics(sku, active_days, created_at=""):
        """Mergea las columnas Full de las dos marcas (Pret y Lavan) para un SKU."""
        edad = edad_en_dias(created_at)
        return {
            **full_metrics_marca(sku, ml_pret_stock_full.get(sku, 0), active_days, "Pret", ml_pret_sales_full, ml_pret_rec_full, edad),
            **full_metrics_marca(sku, ml_lavan_stock_full.get(sku, 0), active_days, "Lavan", ml_lavan_sales_full, ml_lavan_rec_full, edad),
        }

    def ml_sales_by_sku(ml_sales):
        by_sku = defaultdict(int)
        for (kind, key), qty in ml_sales.items():
            if kind == "sku":
                by_sku[key] += qty
        return by_sku

    ml_pret_1h_sku   = ml_sales_by_sku(ml_pret_first)
    ml_pret_2h_sku   = ml_sales_by_sku(ml_pret_second)
    ml_lavan_1h_sku  = ml_sales_by_sku(ml_lavan_first)
    ml_lavan_2h_sku  = ml_sales_by_sku(ml_lavan_second)

    def build_id_to_sku(item_details):
        d = {}
        for item_id, body in item_details.items():
            sku = body.get("seller_custom_field") or body.get("seller_sku") or ""
            if sku:
                d[item_id] = sku
        return d

    def build_sku_to_permalink(item_details):
        d = {}
        for item_id, body in item_details.items():
            sku       = body.get("seller_custom_field") or body.get("seller_sku") or ""
            permalink = body.get("permalink") or body.get("secure_permalink") or ""
            if sku and permalink:
                d[sku] = permalink
            elif permalink:
                d[item_id] = permalink
        return d

    ml_pret_sku_to_url  = build_sku_to_permalink(ml_pret_items)
    ml_lavan_sku_to_url = build_sku_to_permalink(ml_lavan_items)

    def build_tn_url_map(products):
        d = {}
        for prod in products:
            pid = str(prod.get("id", ""))
            url = prod.get("canonical_url") or prod.get("seo_url") or ""
            if not url:
                handle = prod.get("handle", {})
                if isinstance(handle, dict):
                    handle = handle.get("es") or handle.get("en") or next(iter(handle.values()), "")
                if handle:
                    url = f"/{handle}"
            d[pid] = url
        return d

    tn_pret_url_map  = build_tn_url_map(tn_pret_products)
    tn_lavan_url_map = build_tn_url_map(tn_lavan_products)

    ml_pret_id_to_sku  = build_id_to_sku(ml_pret_items)
    ml_lavan_id_to_sku = build_id_to_sku(ml_lavan_items)

    # Resolver ventas guardadas como id → mapear a SKU (también halves)
    def resolve_id_sales(ml_sales, id_to_sku, by_sku, h1_sku, h2_sku, ml_first, ml_second):
        for (kind, k), qty in ml_sales.items():
            if kind == "id" and k in id_to_sku:
                mapped = id_to_sku[k]
                by_sku[mapped]  += qty
                h1_sku[mapped]  += ml_first.get(("id", k), 0)
                h2_sku[mapped]  += ml_second.get(("id", k), 0)

    # Nota: ml_pret_by_sku / ml_lavan_by_sku ya vienen completos y clasificados
    # (Full vs no-Full) desde ml_sales_full_split() más arriba — no hay que
    # volver a resolverlos acá, solo los half-windows (h1/h2) para "Tendencia",
    # que sí quieren el total combinado. Por eso van a un dict descartable.
    resolve_id_sales(ml_pret_sales,  ml_pret_id_to_sku,  defaultdict(int),
                     ml_pret_1h_sku,  ml_pret_2h_sku,  ml_pret_first,  ml_pret_second)
    resolve_id_sales(ml_lavan_sales, ml_lavan_id_to_sku, defaultdict(int),
                     ml_lavan_1h_sku, ml_lavan_2h_sku, ml_lavan_first, ml_lavan_second)

    # ── Construir mapa de SKU → ventas de TN Lavan (para sumar al row de TN Pret)
    # Índice: sku → (sold_tn_lavan, tn_lavan_1h, tn_lavan_2h, url_tn_lavan)
    tn_lavan_sku_index = {}
    for prod in tn_lavan_products:
        lavan_url_map = tn_lavan_url_map
        prod_id = str(prod.get("id", ""))
        lavan_url = lavan_url_map.get(prod_id, "")
        for variant in prod.get("variants", []):
            sku = str(variant.get("sku") or variant.get("id") or "")
            if not sku:
                continue
            sold = tn_lavan_sales.get(sku, 0)
            sold += tn_lavan_sales.get(str(variant.get("id", "")), 0)
            tn_lavan_sku_index[sku] = {
                "sold": sold,
                "1h":   tn_lavan_first.get(sku, 0),
                "2h":   tn_lavan_second.get(sku, 0),
                "url":  lavan_url,
            }

    # ── SKUs ya procesados (para evitar duplicados)
    seen_skus = set()
    rows = []

    # ── PASO 1: procesar todos los productos de TN Pret (fuente de stock)
    for prod in tn_pret_products:
        product_name     = get_name(prod)
        created_at       = prod.get("created_at", "")
        published        = prod.get("published", False)
        product_id       = str(prod.get("id", ""))
        tn_pret_url      = tn_pret_url_map.get(product_id, "")
        prod_days_active = days_active(created_at)
        is_new           = prod_days_active < DAYS

        for variant in prod.get("variants", []):
            sku        = str(variant.get("sku") or variant.get("id") or "")
            supplier   = detect_supplier(product_name, sku)
            stock      = variant.get("stock", 0) or 0
            price      = float(variant.get("price") or 0)
            cost       = float(variant.get("cost") or 0)
            var_name   = variant.get("values", [{}])
            var_label  = " / ".join(
                v.get("es") or v.get("en") or str(v) if isinstance(v, dict) else str(v)
                for v in var_name
            ) if var_name else ""
            stock_mgmt = variant.get("stock_management", True)

            seen_skus.add(sku)

            # Ventas TN Pret
            sold_tn_pret  = tn_pret_sales.get(sku, 0)
            sold_tn_pret += tn_pret_sales.get(str(variant.get("id", "")), 0)
            tn_p_1h = tn_pret_first.get(sku, 0)
            tn_p_2h = tn_pret_second.get(sku, 0)

            # Ventas TN Lavan (mismo SKU, stock compartido)
            lavan_idx     = tn_lavan_sku_index.get(sku, {})
            sold_tn_lavan = lavan_idx.get("sold", 0)
            tn_l_1h       = lavan_idx.get("1h", 0)
            tn_l_2h       = lavan_idx.get("2h", 0)
            url_tn_lavan  = lavan_idx.get("url", "")

            # Ventas ML (ambas cuentas, sin Full — Full es su propio canal más abajo)
            sold_ml_pret  = ml_pret_by_sku.get(sku, 0)
            sold_ml_lavan = ml_lavan_by_sku.get(sku, 0)
            sold_full     = sales_full_by_sku.get(sku, 0)
            ml_1h = ml_pret_1h_sku.get(sku, 0) + ml_lavan_1h_sku.get(sku, 0)
            ml_2h = ml_pret_2h_sku.get(sku, 0) + ml_lavan_2h_sku.get(sku, 0)

            sold_rev   = rev_sales.get(sku, 0)
            total_sold = sold_tn_pret + sold_tn_lavan + sold_ml_pret + sold_ml_lavan + sold_rev + sold_full
            total_1h   = tn_p_1h + tn_l_1h + ml_1h + rev_first.get(sku, 0)
            total_2h   = tn_p_2h + tn_l_2h + ml_2h + rev_second.get(sku, 0)

            # Ventas de los últimos 7 días (mismo criterio de canales que total_sold).
            rec_full     = rec_full_by_sku.get(sku, 0)
            rec_deposito = (tn_pret_recent.get(sku, 0) + tn_pret_recent.get(str(variant.get("id", "")), 0)
                            + tn_lavan_recent.get(sku, 0)
                            + ml_pret_rec_nofull.get(sku, 0) + ml_lavan_rec_nofull.get(sku, 0)
                            + rev_recent.get(sku, 0))

            # Depósito = todo menos Full (Full tiene su propio quiebre/reposición aparte,
            # ver full_metrics). Así "A reponer" no infla la sugerencia de compra con
            # demanda que ni sale del depósito.
            # Velocidad = ventas / días CON STOCK (ver dias_efectivos), no / días de vida.
            ventas_deposito = total_sold - sold_full
            dias_dep    = dias_efectivos(sku, "deposito", prod_days_active)
            destino_full = "vendible" if any(sku in s for s in sin_stock_full.values()) else "full"
            # Velocidad = el MAYOR entre el promedio (días con stock) y el ritmo de los últimos 7 días.
            dias_prom_dep = dias_para_promedio(sku, "deposito", prod_days_active, ventas_deposito)
            vel_dep_prom = ventas_deposito / dias_prom_dep if dias_prom_dep > 0 else 0
            vel_dep_rec  = vel_reciente(rec_deposito, sku, "deposito", prod_days_active)
            vel_dep_diaria  = round(combinar_velocidad(vel_dep_prom, vel_dep_rec), 4)
            dias_prom_full = dias_para_promedio(sku, destino_full, prod_days_active, sold_full)
            vel_full_prom = sold_full / dias_prom_full if dias_prom_full > 0 else 0
            vel_full_rec  = vel_reciente(rec_full, sku, destino_full, prod_days_active)
            vel_diaria  = round(vel_dep_diaria + combinar_velocidad(vel_full_prom, vel_full_rec), 4)
            vel_semanal = round(vel_diaria * 7, 2)
            vel_dep_semanal = round(vel_dep_diaria * 7, 2)

            # La tendencia compara mitades del calendario: usa la ventana, no los días con stock.
            trend_label, trend_pct = calc_trend(total_1h, total_2h, prod_days_active)
            active_days = dias_dep   # lo que se muestra como "Días activo" y mide la confianza

            if vel_dep_diaria > 0 and stock_mgmt:
                dias_quiebre  = int(stock / vel_dep_diaria)
                fecha_quiebre = fecha_quiebre_str(dias_quiebre)
            else:
                dias_quiebre  = 9999
                fecha_quiebre = "—"

            if not stock_mgmt:
                alerta = "⚪ Sin control"
            elif ventas_deposito == 0:
                alerta = "⚫ Sin ventas"
            elif stock == 0 and vel_dep_semanal >= 1:
                alerta = "🔴 SIN STOCK"
            elif dias_quiebre < 14:
                alerta = "🔴 CRÍTICO"
            elif dias_quiebre < 30:
                alerta = "🟡 BAJO"
            else:
                alerta = "🟢 OK"

            if active_days > 45:
                confianza = "🟢 Alta"
            elif active_days > 20:
                confianza = "🟡 Media"
            else:
                confianza = "🔴 Baja"

            margin_pct  = round((price - cost) / price * 100, 1) if price > 0 else 0
            margin_unit = round(price - cost, 2)
            # Sin revendedores: a ellos se les cobra el precio mayorista, no el de la tienda.
            revenue_60  = round((total_sold - sold_rev) * price, 2)
            ganancia_60 = round((total_sold - sold_rev) * margin_unit, 2)
            a_reponer   = units_to_order(stock, vel_dep_diaria) if vel_dep_diaria > 0 else 0

            canal_vals = {
                "ML Pret": sold_ml_pret, "ML Lavan": sold_ml_lavan,
                "TN Pret": sold_tn_pret, "TN Lavan": sold_tn_lavan,
                "Full":    sold_full, "Revendedores": sold_rev,
            }
            canal_dom = max(canal_vals, key=canal_vals.get) if total_sold > 0 else "—"

            rows.append({
                "SKU":                    sku,
                "Producto":               product_name,
                "Variante":               var_label,
                "Marca":                  "Pret a Home / Casa Lavan",
                "Proveedor":              supplier,
                "Precio TN ($)":          price,
                "Costo ($)":              cost,
                "Margen ($)":             margin_unit,
                "Margen (%)":             margin_pct,
                "Publicado":              "Sí" if published else "No",
                "Fecha creación":         created_at[:10] if created_at else "",
                "Días activo (período)":  active_days,
                "¿Producto nuevo?":       "Sí" if is_new else "No",
                "Confianza métrica":      confianza,
                "Unid. ML Pret":          sold_ml_pret,
                "Unid. ML Lavan":         sold_ml_lavan,
                "Unid. TN Pret":          sold_tn_pret,
                "Unid. TN Lavan":         sold_tn_lavan,
                "Unid. revendedores":     sold_rev,
                "Unid. Full":             sold_full,
                "Unid. depósito":         ventas_deposito,
                "Total vendido":          total_sold,
                "Vel. diaria":            vel_diaria,
                "Vel. semanal":           vel_semanal,
                "Vel. diaria depósito":   vel_dep_diaria,
                "Vel. semanal depósito":  vel_dep_semanal,
                "Tendencia":              trend_label,
                "Tendencia (%)":          trend_pct,
                "Stock actual":           stock if stock_mgmt else "Sin ctrl",
                "Días para quiebre":      dias_quiebre if dias_quiebre < 9999 else "—",
                "Fecha quiebre est.":     fecha_quiebre,
                "Alerta stock":           alerta,
                "A reponer (uds)":        a_reponer if vel_diaria > 0 else "—",
                "Canal dominante":        canal_dom,
                "Revenue 60d ($)":        revenue_60,
                "Ganancia bruta 60d ($)": ganancia_60,
                "URL TN Pret":            tn_pret_url,
                "URL TN Lavan":           url_tn_lavan,
                "URL ML Pret":            ml_pret_sku_to_url.get(sku, ""),
                "URL ML Lavan":           ml_lavan_sku_to_url.get(sku, ""),
                **full_metrics(sku, prod_days_active, created_at),
            })

    # ── PASO 2: SKUs exclusivos de TN Lavan (no están en TN Pret)
    for prod in tn_lavan_products:
        product_name     = get_name(prod)
        created_at       = prod.get("created_at", "")
        published        = prod.get("published", False)
        product_id       = str(prod.get("id", ""))
        url_tn_lavan     = tn_lavan_url_map.get(product_id, "")
        prod_days_active = days_active(created_at)
        is_new           = prod_days_active < DAYS

        for variant in prod.get("variants", []):
            sku = str(variant.get("sku") or variant.get("id") or "")
            if sku in seen_skus:
                continue  # Ya procesado desde TN Pret
            seen_skus.add(sku)
            supplier = detect_supplier(product_name, sku)

            stock      = variant.get("stock", 0) or 0
            price      = float(variant.get("price") or 0)
            cost       = float(variant.get("cost") or 0)
            var_name   = variant.get("values", [{}])
            var_label  = " / ".join(
                v.get("es") or v.get("en") or str(v) if isinstance(v, dict) else str(v)
                for v in var_name
            ) if var_name else ""
            stock_mgmt = variant.get("stock_management", True)

            sold_tn_lavan  = tn_lavan_sales.get(sku, 0)
            sold_tn_lavan += tn_lavan_sales.get(str(variant.get("id", "")), 0)
            tn_l_1h = tn_lavan_first.get(sku, 0)
            tn_l_2h = tn_lavan_second.get(sku, 0)

            sold_ml_pret  = ml_pret_by_sku.get(sku, 0)
            sold_ml_lavan = ml_lavan_by_sku.get(sku, 0)
            sold_full     = sales_full_by_sku.get(sku, 0)
            ml_1h = ml_pret_1h_sku.get(sku, 0) + ml_lavan_1h_sku.get(sku, 0)
            ml_2h = ml_pret_2h_sku.get(sku, 0) + ml_lavan_2h_sku.get(sku, 0)

            sold_rev   = rev_sales.get(sku, 0)
            total_sold = sold_tn_lavan + sold_ml_pret + sold_ml_lavan + sold_rev + sold_full
            total_1h   = tn_l_1h + ml_1h + rev_first.get(sku, 0)
            total_2h   = tn_l_2h + ml_2h + rev_second.get(sku, 0)

            # Ventas de los últimos 7 días (mismo criterio de canales que total_sold).
            rec_full     = rec_full_by_sku.get(sku, 0)
            rec_deposito = (tn_lavan_recent.get(sku, 0) + tn_lavan_recent.get(str(variant.get("id", "")), 0)
                            + ml_pret_rec_nofull.get(sku, 0) + ml_lavan_rec_nofull.get(sku, 0)
                            + rev_recent.get(sku, 0))

            # Depósito = todo menos Full (Full tiene su propio quiebre/reposición aparte,
            # ver full_metrics). Así "A reponer" no infla la sugerencia de compra con
            # demanda que ni sale del depósito.
            # Velocidad = ventas / días CON STOCK (ver dias_efectivos), no / días de vida.
            ventas_deposito = total_sold - sold_full
            dias_dep    = dias_efectivos(sku, "deposito", prod_days_active)
            destino_full = "vendible" if any(sku in s for s in sin_stock_full.values()) else "full"
            # Velocidad = el MAYOR entre el promedio (días con stock) y el ritmo de los últimos 7 días.
            dias_prom_dep = dias_para_promedio(sku, "deposito", prod_days_active, ventas_deposito)
            vel_dep_prom = ventas_deposito / dias_prom_dep if dias_prom_dep > 0 else 0
            vel_dep_rec  = vel_reciente(rec_deposito, sku, "deposito", prod_days_active)
            vel_dep_diaria  = round(combinar_velocidad(vel_dep_prom, vel_dep_rec), 4)
            dias_prom_full = dias_para_promedio(sku, destino_full, prod_days_active, sold_full)
            vel_full_prom = sold_full / dias_prom_full if dias_prom_full > 0 else 0
            vel_full_rec  = vel_reciente(rec_full, sku, destino_full, prod_days_active)
            vel_diaria  = round(vel_dep_diaria + combinar_velocidad(vel_full_prom, vel_full_rec), 4)
            vel_semanal = round(vel_diaria * 7, 2)
            vel_dep_semanal = round(vel_dep_diaria * 7, 2)

            # La tendencia compara mitades del calendario: usa la ventana, no los días con stock.
            trend_label, trend_pct = calc_trend(total_1h, total_2h, prod_days_active)
            active_days = dias_dep   # lo que se muestra como "Días activo" y mide la confianza

            if vel_dep_diaria > 0 and stock_mgmt:
                dias_quiebre  = int(stock / vel_dep_diaria)
                fecha_quiebre = fecha_quiebre_str(dias_quiebre)
            else:
                dias_quiebre  = 9999
                fecha_quiebre = "—"

            if not stock_mgmt:
                alerta = "⚪ Sin control"
            elif ventas_deposito == 0:
                alerta = "⚫ Sin ventas"
            elif stock == 0 and vel_dep_semanal >= 1:
                alerta = "🔴 SIN STOCK"
            elif dias_quiebre < 14:
                alerta = "🔴 CRÍTICO"
            elif dias_quiebre < 30:
                alerta = "🟡 BAJO"
            else:
                alerta = "🟢 OK"

            if active_days > 45:
                confianza = "🟢 Alta"
            elif active_days > 20:
                confianza = "🟡 Media"
            else:
                confianza = "🔴 Baja"

            margin_pct  = round((price - cost) / price * 100, 1) if price > 0 else 0
            margin_unit = round(price - cost, 2)
            # Sin revendedores: a ellos se les cobra el precio mayorista, no el de la tienda.
            revenue_60  = round((total_sold - sold_rev) * price, 2)
            ganancia_60 = round((total_sold - sold_rev) * margin_unit, 2)
            a_reponer   = units_to_order(stock, vel_dep_diaria) if vel_dep_diaria > 0 else 0

            canal_vals = {
                "ML Pret": sold_ml_pret, "ML Lavan": sold_ml_lavan,
                "TN Pret": 0, "TN Lavan": sold_tn_lavan,
                "Full":    sold_full, "Revendedores": sold_rev,
            }
            canal_dom = max(canal_vals, key=canal_vals.get) if total_sold > 0 else "—"

            rows.append({
                "SKU":                    sku,
                "Producto":               product_name,
                "Variante":               var_label,
                "Marca":                  "Casa Lavan",
                "Proveedor":              supplier,
                "Precio TN ($)":          price,
                "Costo ($)":              cost,
                "Margen ($)":             margin_unit,
                "Margen (%)":             margin_pct,
                "Publicado":              "Sí" if published else "No",
                "Fecha creación":         created_at[:10] if created_at else "",
                "Días activo (período)":  active_days,
                "¿Producto nuevo?":       "Sí" if is_new else "No",
                "Confianza métrica":      confianza,
                "Unid. ML Pret":          sold_ml_pret,
                "Unid. ML Lavan":         sold_ml_lavan,
                "Unid. TN Pret":          0,
                "Unid. TN Lavan":         sold_tn_lavan,
                "Unid. revendedores":     sold_rev,
                "Unid. Full":             sold_full,
                "Unid. depósito":         ventas_deposito,
                "Total vendido":          total_sold,
                "Vel. diaria":            vel_diaria,
                "Vel. semanal":           vel_semanal,
                "Vel. diaria depósito":   vel_dep_diaria,
                "Vel. semanal depósito":  vel_dep_semanal,
                "Tendencia":              trend_label,
                "Tendencia (%)":          trend_pct,
                "Stock actual":           stock if stock_mgmt else "Sin ctrl",
                "Días para quiebre":      dias_quiebre if dias_quiebre < 9999 else "—",
                "Fecha quiebre est.":     fecha_quiebre,
                "Alerta stock":           alerta,
                "A reponer (uds)":        a_reponer if vel_diaria > 0 else "—",
                "Canal dominante":        canal_dom,
                "Revenue 60d ($)":        revenue_60,
                "Ganancia bruta 60d ($)": ganancia_60,
                "URL TN Pret":            "",
                "URL TN Lavan":           url_tn_lavan,
                "URL ML Pret":            ml_pret_sku_to_url.get(sku, ""),
                "URL ML Lavan":           ml_lavan_sku_to_url.get(sku, ""),
                **full_metrics(sku, prod_days_active, created_at),
            })

    return rows

DEAD_STOCK_DAYS   = 60

SLOW_VEL_WEEKLY   = 0.5

SLOW_DIAS_QUIEBRE = 90

OVER_DIAS_QUIEBRE = 60

def capital_inmovilizado(row):
    stock = row.get("Stock actual", 0)
    cost  = row.get("Costo ($)", 0)
    if isinstance(stock, int) and isinstance(cost, (int, float)) and cost > 0:
        return round(stock * cost, 2)
    return 0

def sobrestock_category(row):
    """Returns (category_label, accion) or None if not overstock."""
    stock     = row.get("Stock actual", 0)
    vel_sem   = row.get("Vel. semanal", 0)
    total_sol = row.get("Total vendido", 0)
    dias_q    = row.get("Días para quiebre", 9999)
    stock_mgmt = isinstance(stock, int)  # "Sin ctrl" is str

    if not stock_mgmt or stock == 0:
        return None

    no_ventas  = (total_sol == 0)
    dias_q_int = dias_q if isinstance(dias_q, int) else 9999

    if no_ventas:
        return ("🔴 Stock muerto", "Liquidar / Devolver")
    elif vel_sem < SLOW_VEL_WEEKLY and dias_q_int > SLOW_DIAS_QUIEBRE:
        return ("🟠 Stock lento", "Promocionar activamente")
    elif dias_q_int > OVER_DIAS_QUIEBRE:
        return ("🟡 Sobrestock", "Monitorear / Descuento leve")
    return None

CATEGORY_KEYWORDS = [
    # Orden importa: classify_product() devuelve la primera que matchea, así
    # que las categorías más específicas van antes que las más genéricas —
    # ej. "funda de almohada" (ropa de cama) tiene que resolverse ANTES de
    # llegar al keyword suelto "almohada", si no cualquier funda de almohada
    # se contaba como si fuera una almohada real (bug reportado por el
    # usuario: "creo que estás mezclando fundas de almohadas con almohadas").
    ("Cortinas",                ["cortina"]),
    ("Frazadas y Mantas",       ["frazada", "manta"]),
    ("Protectores de Colchón",  ["colchón", "colchon"]),
    ("Covers y Almohadones",    ["almohadón", "almohadon", "cover"]),
    ("Alfombras",               ["alfombra"]),
    ("Manteles y Individuales", ["mantel", "individual"]),
    ("Repasadores",             ["repasador"]),
    ("Sábanas",                 ["sábana", "sabana", "sabanas", "sábanas",
                                  "funda de almohada", "fundas de almohada",
                                  "funda almohada", "fundas almohada"]),
    ("Acolchados y Edredones",  ["acolchado", "edredón", "edredon", "quilt", "cubrecama"]),
    ("Toallas y Toallones",     ["toallón", "toallon", "toalla"]),
    ("Almohadas",                ["almohada"]),
]
CATEGORY_OTHER = "Bazar"

def classify_product(nombre):
    texto = (nombre or "").lower()
    for cat, keywords in CATEGORY_KEYWORDS:
        if any(kw in texto for kw in keywords):
            return cat
    return CATEGORY_OTHER

def ml_scroll_item_ids(token, user_id):
    """Igual que ml_get_all_items() pero con paginación scroll (search_type=scan)
    en vez de offset — sin techo de resultados. Extraído tal cual de
    stock_full_diario.py:get_all_item_ids(). Usar para el snapshot diario de
    stock, donde el catálogo puede crecer más allá del límite de offset."""
    item_ids  = []
    scroll_id = None
    total     = None

    while True:
        params = {"limit": 100, "status": "active", "search_type": "scan"}
        if scroll_id:
            params["scroll_id"] = scroll_id

        data = ml_get(
            f"https://api.mercadolibre.com/users/{user_id}/items/search",
            token, params=params
        )
        if not data:
            break

        if total is None:
            total = data.get("paging", {}).get("total", 0)
            tnlog(f"  Total publicaciones activas: {total}")

        batch = data.get("results", [])
        if not batch:
            break

        item_ids.extend(batch)
        scroll_id = data.get("scroll_id")

        if len(item_ids) >= total or not scroll_id:
            break
        time.sleep(0.3)

    if total is None or len(item_ids) < total * (1 - MAX_SIN_LEER):
        raise LecturaIncompleta(f"el listado de publicaciones se cortó en {len(item_ids)} de {total} "
                                f"({ML_ULTIMO_ERROR.motivo})")
    tnlog(f"  ✓ {len(item_ids)} IDs recuperados (scroll)")
    return list(dict.fromkeys(item_ids))


def ml_items_by_ids(token, item_ids, no_leidas=None):
    """Detalle completo (/items/bulk, batches de 20) para una lista de item_ids ya
    conocida — misma lógica de batching que la segunda mitad de
    ml_get_all_items(), separada para poder combinarla con ml_scroll_item_ids().

    include_attributes=all es necesario para que las variaciones Full traigan
    su SELLER_SKU en variation.attributes — sin este parámetro la API omite
    ese campo y ml_stock_by_sku() no puede resolver el SKU de esas unidades.

    Lo que falla se reintenta en tandas más chicas. Lo que aun así no se pudo leer se agrega a la lista `no_leidas`
    (si se pasa): esas publicaciones NO tienen stock 0, no se sabe cuánto tienen.

    Desde el 21/12/2026 Mercado Libre rechaza la consulta vieja `/items?ids=` (primero 403/429, después 410) y hay
    que usar `/items/bulk?ids=`, que contesta `status_code` en vez de `code`. Como no está probado que ese camino
    respete include_attributes=all, las publicaciones Full con alguna variante sin SKU se releen de a una."""
    details, motivos = {}, defaultdict(int)

    def leer(ids, tam):
        """Guarda en details lo que llega; devuelve (ids que fallaron por algo pasajero, si ML está caído)."""
        fallaron, seguidos = [], 0
        for i in range(0, len(ids), tam):
            lote = ids[i:i + tam]
            data = ml_get("https://api.mercadolibre.com/items/bulk", token,
                          params={"ids": ",".join(lote), "include_attributes": "all"})
            if data is None:
                motivos[ML_ULTIMO_ERROR.motivo] += 1
                fallaron += lote
                seguidos += 1
                if seguidos >= ML_CORTE_SEGUIDOS:
                    return fallaron + ids[i + tam:], True
            else:
                seguidos = 0
                resueltos = set()
                for entry in data if isinstance(data, list) else []:
                    body = entry.get("body") or {}
                    code = entry.get("status_code", entry.get("code"))
                    iid = body.get("id") or entry.get("id")
                    if code == 200 and body.get("id"):
                        details[body["id"]] = body
                    # Borrada o ajena: no hay nada para reintentar.
                    if code in (200, 400, 401, 403, 404, 410) and iid:
                        resueltos.add(iid)
                    elif code == 404:
                        resueltos.update(x for x in lote if x in str(body))
                fallaron += [x for x in lote if x not in resueltos]
            time.sleep(0.3)
        return fallaron, False

    item_ids = list(item_ids)
    pendientes, caido = leer(item_ids, 20)
    if pendientes and not caido:
        tnlog(f"  ⚠ {len(pendientes)} publicaciones sin leer {dict(motivos)}: se reintentan de a 5")
        time.sleep(20)
        pendientes, caido = leer(pendientes, 5)
    if not caido:
        pendientes += _completar_skus_full(token, details)
    if no_leidas is not None:
        no_leidas.extend(pendientes)
    if pendientes:
        tnlog(f"  ⚠ {len(pendientes)} de {len(item_ids)} publicaciones quedaron sin leer {dict(motivos)}")
    return details


def _variante_sin_sku(v):
    if str(v.get("seller_sku") or v.get("seller_custom_field") or "").strip():
        return False
    return not any(a.get("id") == "SELLER_SKU" and str(a.get("value_name") or "").strip()
                   for a in (v.get("attribute_combinations") or []) + (v.get("attributes") or []))


def _completar_skus_full(token, details):
    """Relee de a una las publicaciones Full con alguna variante sin SKU (sin el SKU esas unidades no se cuentan).
    Devuelve las que no se pudieron releer, para tratarlas como no leídas (conservan su dato anterior)."""
    faltan = [iid for iid, b in details.items()
              if (b.get("shipping") or {}).get("logistic_type") == "fulfillment"
              and any(_variante_sin_sku(v) for v in b.get("variations") or [])]
    if not faltan:
        return []
    tnlog(f"  {len(faltan)} publicaciones Full con variantes sin SKU: se releen de a una")
    fallaron = []
    for iid in faltan:
        b = ml_get(f"https://api.mercadolibre.com/items/{iid}", token, params={"include_attributes": "all"})
        if b and b.get("id"):
            details[iid] = b
        else:
            fallaron.append(iid)
        time.sleep(0.1)
    return fallaron


def load_supplier_map(url=None):
    """Descarga (o recarga) el mapeo SKU→Proveedor. Llamar antes de build_rows()
    si se quiere que detect_supplier() use el Sheet en vez de solo keywords."""
    global SKU_SUPPLIER_MAP
    SKU_SUPPLIER_MAP = _load_sku_supplier_map(url or _DEFAULT_SUPPLIERS_SHEET)
    return SKU_SUPPLIER_MAP


# ─── FETCH MULTI-CANAL (threads) ───────────────────────────────────────────────

results = {}
fetch_errors = {}


def fetch_all(channels):
    """Descarga ventas+stock de todos los canales `enabled` en paralelo
    (mismo patrón de threading que generar_reporte.py main()). Devuelve
    `results` (dict por canal) y `fetch_errors` (dict canal->error).
    Requiere haber llamado configure() antes."""
    global results, fetch_errors
    results = {}
    fetch_errors = {}
    threads = []
    for key, cfg in channels.items():
        if not cfg.get("enabled", True):
            continue
        fn = worker_tn if cfg["type"] == "tiendanube" else worker_ml
        t = threading.Thread(target=fn, args=(key, cfg), daemon=True)
        threads.append(t)
        t.start()
    for t in threads:
        t.join()
    if fetch_errors:
        tnlog(f"⚠ Errores en canales: {fetch_errors}")
    return results, fetch_errors
