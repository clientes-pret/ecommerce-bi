"""
Reglas del generador de cuotas (Pret a Home): qué opciones de venta tiene cada producto en Mercado Libre y de qué
publicación sale el precio para las que faltan. Sin red ni base: se prueba solo (reposicion/tests/test_cuotas_ml.py).

En ML cada opción es una publicación aparte. Las nuevas comparten `user_product_id` (y stock), pero las viejas con
variantes tienen uno distinto por publicación aunque sea el mismo artículo: por eso un «producto» acá es el SKU. Si
cualquier publicación con ese SKU ya tiene la opción, no falta (crear otra sería duplicarla).
  Clásica = gold_special · 6 cuotas = gold_pro sin etiqueta · 3, 9 y 12 = gold_pro + «3x/9x/12x_campaign».
Los precios NO se calculan acá: salen de los recargos que se editan en la pantalla (dashboard/kits/cuotas-calc.js).
"""

OPCIONES = ("C", "3", "6", "12")          # las que el dueño quiere en todos los productos
PREFERENCIA = ("C", "3", "6", "12", "9")  # de cuál se parte para el precio, en este orden


def opcion(item):
    tags = item.get("tags") or []
    tipo = item.get("listing_type_id")
    if tipo == "gold_special":
        return "C"
    if tipo != "gold_pro":
        return None
    return next((n for n in ("3", "9", "12") if f"{n}x_campaign" in tags), "6")


def _filas(item):
    """Un producto por variante; sin variantes, el de la publicación."""
    if item.get("variaciones"):
        return [(v.get("user_product_id"), v.get("sku"), v) for v in item["variaciones"]]
    return [(item.get("user_product_id"), item.get("sku") or item.get("seller_custom_field"), None)]


def _agrupar(items):
    """[[(publicación, user_product_id, sku, variante)]] juntando lo que comparte producto de ML o SKU."""
    filas = [(it, up, (sku or "").strip(), var) for it in items
             if it.get("status") in ("active", "paused") and "bundle" not in (it.get("tags") or [])
             for up, sku, var in _filas(it) if up]
    padre = {}

    def raiz(k):
        while padre.setdefault(k, k) != k:
            padre[k] = padre[padre[k]]
            k = padre[k]
        return k

    for _, up, sku, _v in filas:
        if sku:
            padre[raiz(up)] = raiz("sku:" + sku.upper())
    grupos = {}
    for f in filas:
        grupos.setdefault(raiz(f[1]), []).append(f)
    return list(grupos.values())


def productos(items):
    """Productos activos a los que les falta alguna opción.

    Una opción pausada también cuenta como «la tiene»: crear otra dejaría una publicación duplicada.
    """
    out = []
    for lista in _agrupar(items):
        activas = [x for x in lista if x[0]["status"] == "active" and opcion(x[0]) and x[0].get("price")]
        if not activas:
            continue
        tienen = {opcion(x[0]) for x in lista} - {None}
        if all(o in tienen for o in OPCIONES):
            continue

        def orden(x):
            it = x[0]
            # Antes que nada la opción; después, que no sea de cuotas con interés ni de catálogo; y la más barata.
            return (PREFERENCIA.index(opcion(it)), "pcj-co-funded" in (it.get("tags") or []),
                    bool(it.get("catalog_listing")), float((x[3] or {}).get("price") or it["price"]), it["id"])

        it, up, sku, var = min(activas, key=orden)
        sku = sku or next((x[2] for x in lista if x[2]), "")
        out.append({
            "up": up,                                    # sobre este se publica
            "ups": sorted({x[1] for x in lista}),        # todos los que hay que mirar antes de publicar
            "sku": sku,
            "titulo": it.get("title") or "",
            "variante": (var or {}).get("nombre"),
            "foto": it.get("foto"),
            "categoria": it.get("category_id"),
            "tienen": [o for o in ("C", "3", "6", "9", "12") if o in tienen],
            "origen_item": it["id"],
            "origen_opcion": opcion(it),
            "origen_lista": float((var or {}).get("price") or it["price"]),
            "catalogo": bool(it.get("catalog_listing")),
            "con_variantes": var is not None,
            "stock": (var or it).get("available_quantity") or 0,
            "full": it.get("logistica") == "fulfillment",
        })
    return out
