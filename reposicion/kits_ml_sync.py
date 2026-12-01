"""
Propone kits virtuales de Mercado Libre para Pret a Home y los guarda en `kits_ml` (los muestra la plataforma Kits Mercado Libre).

Solo LEE Mercado Libre (la búsqueda de componentes es un POST que no crea ni modifica nada). Publicar un kit lo hace
una persona desde la pantalla, con la función kits-api. Corre con .github/workflows/kits_ml.yml.

El registro de GitHub Actions es público: no se imprimen precios, ventas ni costos.

Uso: python3 -m reposicion.kits_ml_sync [--aplicar]     (sin --aplicar no escribe nada)
"""
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import requests

from reposicion import core, db
from reposicion import kits_ml_core as kits

API = "https://api.mercadolibre.com"
# La búsqueda de aptos devuelve hasta 50 por consulta: se pregunta cada palabra con talles, colores o marcas.
TALLES = ("", " 1 plaza", " twin", " 1 plaza y media", " 2 plazas", " queen", " king", " 2 plazas y media")
COLORES = ("", " blanco", " gris", " beige", " natural", " vison", " azul", " negro", " verde", " rosa")
MARCAS = ("", " sakura", " carol", " tramontina", " volf", " laffitte", " home concept", " pret")
BUSQUEDAS = (
    (("sabanas", "juego de sabanas", "cubrecama", "cover", "quilt", "acolchado", "edredon", "plumon", "funda de acolchado"),
     TALLES + COLORES[1:]),
    (("cortina", "cortina blackout", "funda sillon", "funda sofa", "manta", "manta pie de cama", "cortina baño",
      "alfombra baño", "toalla", "toallon", "juego toalla", "toalla cannon", "toalla danubio", "toallon kavanagh", "mantel",
      "individuales", "servilletas", "camino de mesa", "repasador"), COLORES),
    (("cubiertos", "cuchillo", "termo", "mate", "jarra", "vasos", "copas", "olla", "cacerola", "bateria de cocina",
      "sarten", "cafetera", "taza"), MARCAS + COLORES[1:]),
)


def consultas_de_aptitud():
    return [palabra + extra for palabras, extras in BUSQUEDAS for palabra in palabras for extra in extras]


class ML:
    def __init__(self, token):
        self.s = requests.Session()
        self.s.headers["Authorization"] = f"Bearer {token}"

    def pedir(self, metodo, path, intentos=5, **kw):
        status, data = 0, None
        for i in range(intentos):
            try:
                r = self.s.request(metodo, API + path, timeout=60, **kw)
            except requests.RequestException:
                time.sleep(2 * (i + 1))
                continue
            status = r.status_code
            try:
                data = r.json()
            except ValueError:
                data = None
            if status in (429, 500, 502, 503, 504) and i < intentos - 1:
                time.sleep(2 * (i + 1))
                continue
            break
        return status, data

    def get(self, path, **params):
        return self.pedir("GET", path, params=params)


def aptos(ml, uid):
    """{user_product_id: producto} de lo que ML acepta en un kit (la búsqueda no se pudo paginar)."""
    consultas = consultas_de_aptitud()

    def una(texto):
        st, d = ml.pedir("POST", f"/users/{uid}/kits/components/search", params={"searchText": texto, "limit": 50},
                         json={"active_channels": ["marketplace"], "search_filters": {"only_eligible": True}})
        return st, (d or {}).get("products", []) if st == 200 else []

    out, fallas = {}, 0
    with ThreadPoolExecutor(max_workers=4) as ex:
        for st, productos in ex.map(una, consultas):
            fallas += st != 200
            out.update({p["id"]: p for p in productos if p.get("type") == "available"})
    print(f"consultas de aptitud: {len(consultas)} ({fallas} con error) | productos aptos: {len(out)}")
    if fallas > len(consultas) * 0.1:
        raise RuntimeError("Demasiadas consultas de aptitud fallaron: no se toca la lista de propuestas.")
    return out


def publicaciones(ml, uid):
    """Publicaciones activas de los rubros que entran en kits, en el formato que usa kits_ml_core.componente."""
    ids, scroll = [], None
    while True:
        params = {"status": "active", "search_type": "scan", "limit": 100}
        if scroll:
            params["scroll_id"] = scroll
        st, d = ml.get(f"/users/{uid}/items/search", **params)
        if st != 200:
            raise RuntimeError(f"No se pudo listar las publicaciones ({st})")
        if not d.get("results"):
            break
        ids += d["results"]
        scroll = d.get("scroll_id")
    ids = list(dict.fromkeys(ids))

    def attrs(lista):
        return {a.get("id"): a.get("value_name") for a in lista or [] if a.get("value_name")}

    out, leidas = [], 0
    for i in range(0, len(ids), 20):
        st, d = ml.get("/items", ids=",".join(ids[i:i + 20]), include_attributes="all")
        if st == 200:
            cuerpos = [x["body"] for x in d if x.get("code") == 200]
        else:  # el multiget a veces da 403: de a una
            cuerpos = [b for s, b in (ml.get(f"/items/{x}", include_attributes="all") for x in ids[i:i + 20]) if s == 200]
        leidas += len(cuerpos)
        for it in cuerpos:
            if it.get("domain_id") not in kits.GRUPOS or "bundle" in (it.get("tags") or []):  # un kit no entra en otro
                continue
            envio = it.get("shipping") or {}
            o = {k: it.get(k) for k in ("id", "title", "domain_id", "category_id", "price", "listing_type_id", "status",
                                        "condition", "sold_quantity", "seller_custom_field", "user_product_id")}
            o.update(logistica=envio.get("logistic_type"), attrs=attrs(it.get("attributes")),
                     foto=((it.get("pictures") or [{}])[0]).get("secure_url"),
                     variaciones=[{"user_product_id": v.get("user_product_id"), "price": v.get("price"),
                                   "attrs": attrs(v.get("attributes")), "combo": attrs(v.get("attribute_combinations"))}
                                  for v in it.get("variations") or []])
            out.append(o)
    print(f"publicaciones activas: {len(ids)} | leídas: {leidas} | de los rubros de kits: {len(out)}")
    if leidas < len(ids) * 0.95:
        raise RuntimeError("Se leyó menos del 95 % de las publicaciones: no se toca la lista de propuestas.")
    return out


def armar_componentes(ml, items, ok):
    candidatos = []
    for it in items:
        for v in [None] + it["variaciones"]:
            up = (v or it).get("user_product_id")
            if up in ok and (v or not it["variaciones"]):
                candidatos.append((it, up, v))

    def precio(item_id):
        st, d = ml.get(f"/items/{item_id}/sale_price", context="channel_marketplace")
        return item_id, {"amount": d.get("amount"), "regular": d.get("regular_amount")} if st == 200 else None

    with ThreadPoolExecutor(max_workers=6) as ex:
        precios = dict(ex.map(precio, sorted({it["id"] for it, _, _ in candidatos})))
    out = {}
    for it, up, v in candidatos:
        if not precios.get(it["id"]):  # sin el precio de hoy no se propone: el 10 % se calcula sobre ese número
            continue
        c = kits.componente({**it, "venta": precios[it["id"]]}, up, ok[up], v)
        # Si el mismo producto está en dos publicaciones, queda la más barata: es la que paga el cliente.
        if c and (up not in out or c["precio"] < out[up]["precio"]):
            out[up] = {**c, "vendidas": max(c["vendidas"], out.get(up, {}).get("vendidas", 0))}
    return list(out.values())


def ventas_y_costos(config, componentes):
    desde = (date.today() - timedelta(days=90)).isoformat()
    vendidas = {}
    for f in db.select(config, "repo_ventas_items", {
            "select": "sku,cantidad", "canal": "eq.ml_pret", "fecha": f"gte.{desde}",
            "or": "(estado.is.null,estado.neq.cancelada)", "order": "id.asc"}):
        k = (f.get("sku") or "").strip().upper()
        vendidas[k] = vendidas.get(k, 0) + (f.get("cantidad") or 0)
    costos = {(f["sku"] or "").strip().upper(): float(f["costo"]) for f in db.select(
        config, "scorecard_costos_ecomapp", {"select": "sku,costo", "order": "sku.asc"}) if f.get("costo")}
    for c in componentes:
        k = c["sku"].strip().upper()
        c["vendidas"] = vendidas.get(k, 0)  # unidades vendidas en ML Pret en 90 días (ordena las propuestas)
        c["costo"] = costos.get(k)


def actualizar_publicados(config, ml, guardadas):
    """Precios de hoy de los productos de cada kit publicado, para avisar si el precio del kit quedó viejo."""
    cuantos = 0
    for g in guardadas:
        if g["estado"] != "publicada":
            continue
        nuevos = []
        for c in g["componentes"]:
            st, venta = ml.get(f"/items/{c['item_id']}/sale_price", context="channel_marketplace")
            st_item, item = ml.get(f"/items/{c['item_id']}")
            if st != 200 or st_item != 200 or not venta.get("amount"):
                break  # sin todos los precios no se toca: la suma quedaría mezclada
            nuevos.append({**c, "precio": venta["amount"], "precio_base": item.get("price")})
        else:
            db.patch(config, "kits_ml", {"id": f"eq.{g['id']}"},
                     {"componentes": nuevos, "suma_hoy": round(sum(c["precio"] for c in nuevos), 2)})
            cuantos += 1
    return cuantos


def estimador(ml, uid):
    """Comisión (con cargo fijo) y envío según ML para un precio. Devuelve None donde ML no contesta."""
    cache = {}

    def comision(precio, c):
        k = ("c", round(precio), c["categoria"], c["tipo_publicacion"], c["logistica"])
        if k not in cache:
            st, d = ml.get("/sites/MLA/listing_prices", price=precio, category_id=c["categoria"],
                           listing_type_id=c["tipo_publicacion"], logistic_type=c["logistica"], shipping_mode="me2")
            fila = d[0] if isinstance(d, list) and d else d
            cache[k] = (fila or {}).get("sale_fee_amount") if st == 200 else None
        return cache[k]

    def envio(precio, c, dimensiones=None):
        if precio < kits.ENVIO_GRATIS_DESDE:
            return 0  # lo paga el comprador
        k = ("e", round(precio, -2), c["item_id"], dimensiones, c["logistica"])
        if k not in cache:
            params = {"item_price": precio, "listing_type_id": c["tipo_publicacion"], "mode": "me2", "condition": "new",
                      "logistic_type": c["logistica"], "free_shipping": "true", "verbose": "true"}
            params.update({"dimensions": dimensiones} if dimensiones else {"item_id": c["item_id"]})
            st, d = ml.get(f"/users/{uid}/shipping_options/free", **params)
            cache[k] = (((d or {}).get("coverage") or {}).get("all_country") or {}).get("list_cost") if st == 200 else None
        return cache[k]

    def neto(precio, c, dimensiones=None):
        a, b = comision(precio, c), envio(precio, c, dimensiones)
        return None if a is None or b is None else {"comision": a, "envio": b, "neto": round(precio - a - b, 2)}

    def estimar(p):
        partes = p["componentes"]
        principal = dict(partes[0])
        if all(c["stock_full"] > 0 for c in partes):
            principal["logistica"] = "fulfillment"
        dim = kits.paquete(partes)
        kit = neto(p["precio_kit"], principal, dim) if dim else None
        sueltos = [neto(c["precio"], c) for c in partes]
        costos = [c.get("costo") for c in partes]
        costo = None if None in costos else round(sum(costos), 2)

        def queda(precio):
            r = neto(precio, principal, dim)
            return None if r is None else r["neto"]

        return {
            "kit": kit,
            "sueltos_neto": None if None in sueltos else round(sum(s["neto"] for s in sueltos), 2),
            "costo": costo,
            "precio_minimo": kits.precio_minimo(queda, costo, p["precio_kit"]) if dim else None,
        }

    return estimar


def main(aplicar):
    config = db.load_config()
    ml = ML(core.ml_ensure_token("ml_pret", config["channels"]["ml_pret"]))
    st, yo = ml.get("/users/me")
    if st != 200:
        raise RuntimeError(f"Mercado Libre no aceptó el acceso ({st})")
    uid = yo["id"]
    ok = aptos(ml, uid)
    componentes = armar_componentes(ml, publicaciones(ml, uid), ok)
    ventas_y_costos(config, componentes)
    guardadas = db.select(config, "kits_ml", {"select": "id,clave,estado,componentes", "order": "id.asc"}) if aplicar else []
    usadas = [g["clave"] for g in guardadas if g["estado"] != "propuesta"]
    propuestas = kits.proponer(componentes, excluidas=usadas)
    estimar = estimador(ml, uid)
    with ThreadPoolExecutor(max_workers=4) as ex:
        for p, e in zip(propuestas, ex.map(estimar, propuestas)):
            p["estimacion"] = e
    resumen = {}
    for p in propuestas:
        k = (p["regla"], "full" if p["solo_full"] else "resto")
        resumen[k] = resumen.get(k, 0) + 1
    print(f"productos que pueden entrar en un kit: {len(componentes)} | propuestas: {len(propuestas)}")
    for k, n in sorted(resumen.items()):
        print(f"  {k[0]} ({k[1]}): {n}")
    if not aplicar:
        print("(sin --aplicar: no se escribe nada)")
        return
    if not propuestas:
        raise RuntimeError("No salió ninguna propuesta: no se borra la lista anterior.")
    ahora = datetime.now(timezone.utc).isoformat()
    # `estado` no va en la carga: las nuevas nacen "propuesta" y las demás conservan el que tienen.
    db.upsert(config, "kits_ml", [{**p, "visto_at": ahora} for p in propuestas], "clave")
    db.delete(config, "kits_ml", {"estado": "eq.propuesta", "visto_at": f"lt.{ahora}"})
    print(f"kits publicados con precios actualizados: {actualizar_publicados(config, ml, guardadas)}")
    print("guardado")


if __name__ == "__main__":
    main(aplicar="--aplicar" in sys.argv)
