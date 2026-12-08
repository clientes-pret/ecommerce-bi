"""
Guarda en `cuotas_ml` los productos de Pret a Home en Mercado Libre a los que les falta Clásica, 3, 6 o 12 cuotas
(los muestra Generador de Publicaciones ML → Generador de cuotas).

Solo LEE Mercado Libre: crear una publicación lo hace una persona desde la pantalla, con la función cuotas-api.
Corre con .github/workflows/cuotas_ml.yml. El registro de GitHub Actions es público: no se imprimen precios ni ventas.

Uso: python3 -m reposicion.cuotas_ml_sync [--aplicar]     (sin --aplicar no escribe nada)
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from reposicion import core, db
from reposicion import cuotas_ml_core as cuotas
from reposicion.kits_ml_sync import ML

CAMPOS = ("id", "title", "status", "listing_type_id", "tags", "user_product_id", "catalog_listing", "price",
          "category_id", "seller_custom_field", "available_quantity")


def _attr(lista, clave):
    return next((a.get("value_name") for a in lista or [] if a.get("id") == clave), None)


def recortar(b):
    o = {k: b.get(k) for k in CAMPOS}
    o["sku"] = _attr(b.get("attributes"), "SELLER_SKU")
    o["foto"] = (b.get("thumbnail") or "").replace("http://", "https://") or None
    o["logistica"] = (b.get("shipping") or {}).get("logistic_type")
    o["variaciones"] = [{
        "user_product_id": v.get("user_product_id"), "price": v.get("price"),
        "available_quantity": v.get("available_quantity"),
        "sku": _attr(v.get("attributes"), "SELLER_SKU") or v.get("seller_custom_field"),
        "nombre": " · ".join(a.get("value_name") for a in v.get("attribute_combinations") or [] if a.get("value_name")) or None,
    } for v in b.get("variations") or []]
    return o


def publicaciones(ml, uid):
    ids = []
    for estado in ("active", "paused"):
        scroll = None
        while True:
            params = {"status": estado, "search_type": "scan", "limit": 100}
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

    def lote(parte):
        st, d = ml.get("/items", ids=",".join(parte), include_attributes="all")
        if st == 200:
            return [recortar(x["body"]) for x in d if x.get("code") == 200]
        return [recortar(b) for s, b in (ml.get(f"/items/{x}", include_attributes="all") for x in parte) if s == 200]

    with ThreadPoolExecutor(max_workers=4) as ex:
        items = [i for parte in ex.map(lote, [ids[n:n + 20] for n in range(0, len(ids), 20)]) for i in parte]
    print(f"publicaciones: {len(ids)} | leídas: {len(items)}")
    # Con publicaciones sin leer, un producto podría figurar sin una opción que ya tiene y se publicaría dos veces.
    if len(items) < len(ids) * 0.995:
        raise RuntimeError("Se leyó menos del 99,5 % de las publicaciones: no se toca la lista.")
    return items


def precios_de_hoy(ml, filas):
    def uno(item_id):
        st, d = ml.get(f"/items/{item_id}/sale_price", context="channel_marketplace")
        return item_id, d.get("amount") if st == 200 else None

    with ThreadPoolExecutor(max_workers=6) as ex:
        hoy = dict(ex.map(uno, sorted({f["origen_item"] for f in filas})))
    for f in filas:
        v = hoy.get(f["origen_item"])
        f["origen_hoy"] = float(v) if v else None


def ventas(config, filas):
    desde = (date.today() - timedelta(days=90)).isoformat()
    por_sku = {}
    for f in db.select(config, "repo_ventas_items", {
            "select": "sku,cantidad", "canal": "eq.ml_pret", "fecha": f"gte.{desde}",
            "or": "(estado.is.null,estado.neq.cancelada)", "order": "id.asc"}):
        k = (f.get("sku") or "").strip().upper()
        por_sku[k] = por_sku.get(k, 0) + (f.get("cantidad") or 0)
    for f in filas:
        f["vendidas"] = por_sku.get(f["sku"].upper(), 0) if f["sku"] else 0


def main(aplicar):
    config = db.load_config()
    ml = ML(core.ml_ensure_token("ml_pret", config["channels"]["ml_pret"]))
    st, yo = ml.get("/users/me")
    if st != 200:
        raise RuntimeError(f"Mercado Libre no aceptó el acceso ({st})")
    filas = cuotas.productos(publicaciones(ml, yo["id"]))
    precios_de_hoy(ml, filas)
    ventas(config, filas)
    print(f"productos con alguna opción faltante: {len(filas)}")
    for o in cuotas.OPCIONES:
        print(f"  sin {o}: {sum(o not in f['tienen'] for f in filas)}")
    if not aplicar:
        print("(sin --aplicar: no se escribe nada)")
        return
    if not filas:
        raise RuntimeError("No salió ningún producto: no se borra la lista anterior.")
    ahora = datetime.now(timezone.utc).isoformat()
    db.upsert(config, "cuotas_ml", [{**f, "visto_at": ahora} for f in filas], "up")
    db.delete(config, "cuotas_ml", {"visto_at": f"lt.{ahora}"})
    print("guardado")


if __name__ == "__main__":
    main(aplicar="--aplicar" in sys.argv)
