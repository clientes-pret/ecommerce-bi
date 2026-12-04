"""Un día con venta de depósito es un día en que se pudo vender.

Correr:  python3 -m reposicion.tests.test_dias_con_venta
"""
from datetime import datetime

from reposicion import core


def _preparar(filas):
    core.configure(days=60, coverage_days=30, now=datetime.fromisoformat("2026-12-03T12:00:00+00:00"))
    core.set_stock_days(core.contar_dias_con_stock(filas))


def _foto(fecha, dep):
    return {"fecha": fecha, "sku": "A", "stock_deposito": dep, "stock_full_pret": 0, "stock_full_lavan": 0}


def test_ventas_de_muchos_dias_no_se_dividen_por_un_solo_dia_con_stock():
    _preparar([_foto("2026-12-02", 282)])
    ventas = {f"2026-11-{d:02d}": 6 for d in range(1, 31)} | {"2026-12-02": 5}
    core.sumar_dias_con_venta({"A": ventas})
    assert core.dias_efectivos("A", "deposito", 60) == 31   # 1 con stock + 30 con venta sin foto


def test_un_dia_que_ya_tenia_stock_no_se_cuenta_dos_veces():
    _preparar([_foto(f"2026-11-{d:02d}", 5) for d in range(1, 21)])
    core.sumar_dias_con_venta({"A": {"2026-11-05": 1, "2026-11-25": 4}})
    assert core.dias_efectivos("A", "deposito", 60) == 21


def test_sin_dias_con_stock_sigue_usando_la_ventana_entera():
    _preparar([_foto("2026-11-05", 0)])
    core.sumar_dias_con_venta({"A": {"2026-11-05": 3}, "B": {"2026-11-05": 3}})
    assert core.dias_efectivos("A", "deposito", 60) == 60
    assert core.dias_efectivos("B", "deposito", 60) == 60


def test_pocas_ventas_sueltas_sin_stock_no_cambian_nada():
    _preparar([_foto(f"2026-11-{d:02d}", 5) for d in range(1, 11)])
    ventas = {f"2026-11-{d:02d}": 5 for d in range(1, 11)} | {"2026-11-20": 1, "2026-11-21": 1}
    core.sumar_dias_con_venta({"A": ventas})
    assert core.dias_efectivos("A", "deposito", 60) == 10


def test_ventas_de_deposito_excluye_full():
    items = {"F": {"shipping": {"logistic_type": "fulfillment"}}, "N": {"shipping": {"logistic_type": "self_service"}}}
    orden = lambda dia, item: {"date_created": dia + "T10:00:00", "order_items": [{"item": {"id": item, "seller_sku": "A"}, "quantity": 1}]}
    r = {"ml_pret": {"orders": [orden("2026-11-01", "F"), orden("2026-11-02", "N")], "item_details": items},
         "tn_pret": {"orders": [{"created_at": "2026-11-03T10:00:00", "products": [{"sku": "A", "quantity": 1}]}]}}
    assert core.ventas_deposito_por_dia(r) == {"A": {"2026-11-02": 1, "2026-11-03": 1}}


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
