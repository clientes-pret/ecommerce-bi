"""python3 -m reposicion.tests.test_cuotas_ml"""
from reposicion import cuotas_ml_core as c


def item(i, tipo="gold_special", tags=(), up="U1", precio=100, **extra):
    return {"id": i, "status": "active", "listing_type_id": tipo, "tags": list(tags), "user_product_id": up,
            "price": precio, "sku": "SKU1", "title": "Sábana", "available_quantity": 3, **extra}


def test_opcion():
    assert c.opcion(item("a")) == "C"
    assert c.opcion(item("a", tags=["pcj-co-funded"])) == "C"
    assert c.opcion(item("a", "gold_pro")) == "6"
    assert c.opcion(item("a", "gold_pro", ["3x_campaign"])) == "3"
    assert c.opcion(item("a", "gold_pro", ["12x_campaign", "mshops_12x_campaign"])) == "12"
    assert c.opcion(item("a", "free")) is None


def test_faltantes_y_origen():
    [p] = c.productos([item("a", "gold_pro", precio=122), item("b", precio=110), item("c", precio=100, catalog_listing=True)])
    assert p["tienen"] == ["C", "6"]
    assert (p["origen_item"], p["origen_opcion"], p["origen_lista"]) == ("b", "C", 110)


def test_pausada_cuenta_pero_no_sirve_de_precio():
    [p] = c.productos([item("a"), item("b", "gold_pro", ["3x_campaign"], status="paused")])
    assert p["tienen"] == ["C", "3"] and p["origen_item"] == "a"
    assert c.productos([item("a", status="paused")]) == []


def test_completo_y_kits_no_aparecen():
    cuatro = [item("a"), item("b", "gold_pro", ["3x_campaign"]), item("d", "gold_pro"), item("e", "gold_pro", ["12x_campaign"])]
    assert c.productos(cuatro) == []
    assert c.productos([item("a", tags=["bundle"])]) == []


def test_mismo_sku_en_dos_productos_de_ml_es_uno_solo():
    [p] = c.productos([item("a"), item("b", "gold_pro", ["3x_campaign"], up="U2")])
    assert p["tienen"] == ["C", "3"] and p["up"] == "U1" and p["ups"] == ["U1", "U2"]
    assert len(c.productos([item("a", sku=None), item("b", up="U2", sku=None)])) == 2


def test_variantes_son_productos_distintos():
    it = item("a", up=None, variaciones=[
        {"user_product_id": "U1", "sku": "S-ROJO", "price": 100, "available_quantity": 2, "nombre": "Rojo"},
        {"user_product_id": "U2", "sku": "S-AZUL", "price": 90, "available_quantity": 0, "nombre": "Azul"}])
    out = {p["up"]: p for p in c.productos([it, item("b", "gold_pro", up="U2", precio=130, sku="S-AZUL")])}
    assert out["U1"]["sku"] == "S-ROJO" and out["U1"]["con_variantes"] and out["U1"]["tienen"] == ["C"]
    assert out["U2"]["tienen"] == ["C", "6"] and out["U2"]["origen_lista"] == 90


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
