"""
Guarda en `mkt_ml_precios` el precio de hoy de cada SKU de Pret a Home en Mercado Libre, por tipo de publicación
(Clásica, 3, 6 y 12 cuotas). Lo usan las estrategias de precio de Marketing con referencia «Mercado Libre»
(reposicion/dashboard/marketing/precios-calc.js).

Solo LEE Mercado Libre. Corre en .github/workflows/cuotas_ml.yml después del generador de cuotas. El registro de
GitHub Actions es público: no se imprimen precios ni SKUs.
Uso: python3 -m reposicion.mkt_ml_precios_sync [--aplicar]     (sin --aplicar no escribe nada)
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from reposicion import core, db
from reposicion.cuotas_ml_core import opcion
from reposicion.cuotas_ml_sync import publicaciones
from reposicion.kits_ml_sync import ML

CAMPO = {"C": "clasica", "3": "c3", "6": "c6", "12": "c12"}


def armar(items, hoy):
    """items: publicaciones (formato de cuotas_ml_sync.publicaciones). hoy: {item_id: {"amount", "regular_amount"}}.
    Devuelve una fila por SKU con la publicación activa más barata de cada tipo (sin kits)."""
    mejor = {}
    for it in items:
        o = opcion(it)
        if it.get("status") != "active" or o not in CAMPO or "bundle" in (it.get("tags") or []):
            continue
        s = hoy.get(it["id"]) or {}
        for v in it.get("variaciones") or [None]:
            sku = ((v or {}).get("sku") or it.get("sku") or it.get("seller_custom_field") or "").strip().upper()
            # Las variantes de una publicación tienen el mismo precio; el de hoy (con promoción) es por publicación.
            precio = s.get("amount") or (v or {}).get("price") or it.get("price")
            if not sku or not precio:
                continue
            precio = float(precio)
            regular = float(s.get("regular_amount") or precio)
            actual = mejor.setdefault(sku, {}).get(o)
            if actual is None or precio < actual[0]:
                mejor[sku][o] = (precio, max(regular, precio), it["id"])
    filas = []
    for sku, ops in mejor.items():
        f = {"sku": sku, "clasica": None, "clasica_tachado": None, "c3": None, "c6": None, "c12": None, "items": {}}
        for o, (precio, regular, item) in ops.items():
            f[CAMPO[o]] = round(precio, 2)
            f["items"][o] = item
            if o == "C":
                f["clasica_tachado"] = round(regular, 2)
        filas.append(f)
    return filas


def precios_de_hoy(ml, items):
    def uno(item_id):
        st, d = ml.get(f"/items/{item_id}/sale_price", context="channel_marketplace")
        return item_id, d if st == 200 and d else None

    activos = sorted({it["id"] for it in items if it.get("status") == "active" and opcion(it) in CAMPO})
    with ThreadPoolExecutor(max_workers=6) as ex:
        hoy = dict(ex.map(uno, activos))
    faltan = sum(1 for v in hoy.values() if v is None)
    print(f"publicaciones activas: {len(activos)} | sin precio de hoy: {faltan}")
    # Sin el precio de hoy se usaría el de lista (sin promoción): con muchas faltas, mejor no tocar nada.
    if activos and faltan > len(activos) * 0.02:
        raise RuntimeError("Faltó el precio de hoy en más del 2 % de las publicaciones: no se toca la tabla.")
    return {k: v for k, v in hoy.items() if v}


def main(aplicar):
    config = db.load_config()
    ml = ML(core.ml_ensure_token("ml_pret", config["channels"]["ml_pret"]))
    st, yo = ml.get("/users/me")
    if st != 200:
        raise RuntimeError(f"Mercado Libre no aceptó el acceso ({st})")
    items = publicaciones(ml, yo["id"])
    filas = armar(items, precios_de_hoy(ml, items))
    print(f"SKUs: {len(filas)} | con Clásica: {sum(1 for f in filas if f['clasica'])} | con cuotas: "
          f"{sum(1 for f in filas if f['c3'] or f['c6'] or f['c12'])}")
    if not aplicar:
        print("(sin --aplicar: no se escribe nada)")
        return
    if len(filas) < 500:
        raise RuntimeError("Salieron muy pocos SKUs: no se toca la tabla.")
    ahora = datetime.now(timezone.utc).isoformat()
    for i in range(0, len(filas), 500):
        db.upsert(config, "mkt_ml_precios", [{**f, "visto_at": ahora} for f in filas[i:i + 500]], "sku")
    db.delete(config, "mkt_ml_precios", {"visto_at": f"lt.{ahora}"})
    print("guardado")


if __name__ == "__main__":
    main(aplicar="--aplicar" in sys.argv)
