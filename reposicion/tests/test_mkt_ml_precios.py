"""Pruebas de reposicion/mkt_ml_precios_sync.armar.  Correr: python3 -m reposicion.tests.test_mkt_ml_precios"""
from reposicion.mkt_ml_precios_sync import armar


def it(id_, tipo, tags=(), price=100, sku="A", variaciones=None, status="active"):
    return {"id": id_, "listing_type_id": tipo, "tags": list(tags), "price": price, "sku": sku, "status": status,
            "variaciones": variaciones or []}


def test_un_precio_por_tipo_el_mas_barato():
    items = [it("1", "gold_special", price=30000), it("2", "gold_special", price=32000),
             it("3", "gold_pro", ["3x_campaign"], price=35000), it("4", "gold_pro", price=40000),
             it("5", "gold_pro", ["12x_campaign"], price=50000)]
    hoy = {"1": {"amount": 25000, "regular_amount": 30000}, "2": {"amount": 24000, "regular_amount": 32000},
           "3": {"amount": 33000}, "4": {"amount": 40000}, "5": {"amount": 48000, "regular_amount": 50000}}
    [f] = armar(items, hoy)
    assert f["sku"] == "A"
    assert (f["clasica"], f["clasica_tachado"]) == (24000, 32000), f   # la más barata hoy y SU tachado
    assert (f["c3"], f["c6"], f["c12"]) == (33000, 40000, 48000), f
    assert f["items"] == {"C": "2", "3": "3", "6": "4", "12": "5"}


def test_variantes_pausadas_y_kits():
    items = [it("1", "gold_special", price=1000, sku=None, variaciones=[{"sku": "x-1", "price": 1000}, {"sku": "X-2", "price": 1000}]),
             it("2", "gold_special", price=10, sku="X-1", status="paused"),
             it("3", "gold_special", ["bundle"], price=5, sku="X-1"),
             it("4", "free", price=1, sku="X-1")]
    filas = {f["sku"]: f for f in armar(items, {"1": {"amount": 900}})}
    assert set(filas) == {"X-1", "X-2"}
    assert filas["X-1"]["clasica"] == 900 and filas["X-1"]["clasica_tachado"] == 900


if __name__ == "__main__":
    test_un_precio_por_tipo_el_mas_barato()
    test_variantes_pausadas_y_kits()
    print("ok")
