"""Las ventas de revendedores cuentan como demanda de Depósito (nunca de Full).

Correr:  python3 -m reposicion.tests.test_revendedores_deposito
"""
from datetime import datetime

from reposicion import core
from reposicion.jobs import weekly_calc


def _fila(rev, catalogo="tn_pret"):
    core.configure(days=60, coverage_days=30, now=datetime.fromisoformat("2026-12-29T12:00:00+00:00"))
    core.set_stock_days({})
    producto = {"id": 1, "name": {"es": "P"}, "created_at": "2025-01-01T00:00:00+00:00", "published": True,
                "variants": [{"id": 9, "sku": "A", "stock": 10, "price": "100", "cost": "40"}]}
    results = {"tn_pret": {"products": []}, "tn_lavan": {"products": []}, "revendedores": {}}
    results[catalogo]["products"] = [producto]
    propias = [{"created_at": "2026-12-01T12:00:00+00:00", "products": [{"sku": "A", "quantity": 30}]}]
    weekly_calc.cargar_ventas_tn(results[catalogo], propias)
    weekly_calc.cargar_ventas_tn(results["revendedores"], [
        {"created_at": f, "products": [{"sku": "A", "quantity": n}]} for f, n in rev])
    return core.build_rows(results)[0]


def test_suman_a_deposito_y_a_reponer():
    for catalogo in ("tn_pret", "tn_lavan"):
        sin, con = _fila([], catalogo), _fila([("2026-12-05T12:00:00+00:00", 30)], catalogo)
        assert (sin["Unid. depósito"], sin["Vel. diaria depósito"], sin["A reponer (uds)"]) == (30, 0.5, 5)
        assert (con["Unid. depósito"], con["Vel. diaria depósito"], con["A reponer (uds)"]) == (60, 1.0, 20)
        assert con["Unid. revendedores"] == 30 and con["Unid. Full"] == 0
        assert con["Vel. Full Pret (diaria)"] == 0


def test_no_cambian_lo_facturado_a_precio_de_tienda():
    assert _fila([])["Revenue 60d ($)"] == _fila([("2026-12-05T12:00:00+00:00", 30)])["Revenue 60d ($)"] == 3000


def test_las_de_la_ultima_semana_cuentan_en_el_ritmo_reciente():
    vieja, nueva = _fila([("2026-12-05T12:00:00+00:00", 21)]), _fila([("2026-12-27T12:00:00+00:00", 21)])
    assert nueva["Vel. diaria depósito"] > vieja["Vel. diaria depósito"]


def test_cuentan_como_dia_con_venta():
    r = {"revendedores": {"orders": [{"created_at": "2026-12-05T10:00:00", "products": [{"sku": "A", "quantity": 2}]}]}}
    assert core.ventas_deposito_por_dia(r) == {"A": {"2026-12-05": 2}}


def test_se_leen_sin_canceladas():
    pedido = {}
    original = weekly_calc.db.select
    weekly_calc.db.select = lambda c, t, params: pedido.update(t=t, **params) or [
        {"id": 1, "sku": "A", "cantidad": 2, "creado_at": "2026-12-05T10:00:00+00:00"}]
    try:
        ordenes = weekly_calc._ventas_revendedores({}, "2026-10-30")
    finally:
        weekly_calc.db.select = original
    assert pedido["t"] == "rev_ordenes" and pedido["estado"] == "neq.cancelada" and pedido["order"]
    assert ordenes == [{"created_at": "2026-12-05T10:00:00+00:00", "products": [{"sku": "A", "quantity": 2}]}]


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
