"""Pruebas de reposicion/mkt_reposicion.py (lógica pura, sin red ni base de datos).

Correr:  python3 -m reposicion.tests.test_mkt_reposicion
"""

from datetime import datetime, timezone

from reposicion import core
from reposicion.mkt_reposicion import alerta_web, calcular_sku, stock_por_sku, sumar_ventas


def _preparar(dias_con_stock=None):
    core.configure(days=60, coverage_days=60, now=datetime(2026, 12, 2, 12, tzinfo=timezone.utc))
    core.set_stock_days(dias_con_stock or {})


def test_agotado_que_vende_poco_es_sin_stock_no_critico():
    # core.py solo marca SIN STOCK si vende >= 1 por semana; acá cualquier agotado con ventas en la ventana lo es.
    assert alerta_web(0, 3, 0) == "sin_stock"
    assert alerta_web(0, 0, 0) == "sin_ventas"


def test_umbrales_14_y_30_dias():
    assert alerta_web(10, 50, 13) == "critico"
    assert alerta_web(10, 50, 14) == "bajo"
    assert alerta_web(10, 50, 29) == "bajo"
    assert alerta_web(10, 50, 30) == "ok"


def test_misma_formula_que_core():
    _preparar()
    # 60 ventas en 60 días sin historial de stock = 1 por día; sin ritmo reciente mayor, la velocidad es 1.
    r = calcular_sku("A", 60, 7, stock=10, cobertura=60)
    assert r["vel_diaria"] == 1.0 and r["dias_quiebre"] == 10 and r["alerta"] == "critico"
    assert r["a_reponer"] == core.units_to_order(10, 1.0, 60) == 50


def test_pico_reciente_sube_la_velocidad_y_baja_reciente_no_la_baja():
    _preparar()
    pico = calcular_sku("A", 60, 28, stock=0, cobertura=60)           # 4 por día la última semana
    assert pico["vel_diaria"] == core.combinar_velocidad(1.0, 4.0) > 1.0
    baja = calcular_sku("A", 60, 0, stock=0, cobertura=60)
    assert baja["vel_diaria"] == 1.0


def test_dias_con_stock_dividen_la_velocidad():
    # 10 ventas en 10 días con stock (producto viejo que reingresó): vende 1 por día, no 10/60.
    _preparar({"A": {"deposito": 10, "deposito_7d": 7}})
    assert calcular_sku("A", 10, 0, stock=5, cobertura=60)["vel_diaria"] == 1.0


def test_sin_ventas_no_hay_velocidad():
    _preparar()
    r = calcular_sku("A", 0, 0, stock=5, cobertura=60)
    assert r["vel_diaria"] == 0 and r["dias_quiebre"] is None and r["a_reponer"] == 0 and r["alerta"] == "sin_ventas"


def test_sku_repetido_cuenta_una_vez_con_el_mayor_stock():
    prods = [
        {"product_id": 1, "nombre": "Viejo", "publicado": True, "variantes": [{"sku": "X", "stock": 5, "nombre": "Q"}]},
        {"product_id": 2, "nombre": "Unificado", "publicado": True, "variantes": [{"sku": "X", "stock": 9, "nombre": "Q"}]},
        {"product_id": 3, "nombre": "Oculto", "publicado": False, "variantes": [{"sku": "Y", "stock": 4}]},
    ]
    out = stock_por_sku(prods)
    assert out["X"][0] == 9 and out["X"][2] == "Unificado" and "Y" not in out


def test_ventas_en_60_30_y_7_dias():
    hoy = datetime(2026, 12, 2, 12, tzinfo=timezone.utc)
    filas = [{"sku": "A", "cantidad": 2, "creado_at": "2026-12-01T10:00:00+00:00"},
             {"sku": "A", "cantidad": 3, "creado_at": "2026-11-10T10:00:00+00:00"},
             {"sku": "A", "cantidad": 5, "creado_at": "2026-10-20T10:00:00+00:00"},
             {"sku": "", "cantidad": 9, "creado_at": "2026-12-01T10:00:00+00:00"}]
    assert sumar_ventas(filas, hoy)["A"] == [10, 5, 2] and "" not in sumar_ventas(filas, hoy)


if __name__ == "__main__":
    for nombre, fn in list(globals().items()):
        if nombre.startswith("test_"):
            fn()
            print("ok", nombre)
    core.configure(days=60, coverage_days=30)
