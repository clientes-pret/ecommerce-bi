"""Pruebas de reposicion/cc_planilla_core.py (lógica pura, sin red ni base). Datos inventados.

Correr:  python3 -m reposicion.tests.test_cc_planilla
"""

import datetime as dt
from decimal import Decimal

from reposicion import cc_planilla_core as core

HOY = dt.date(2026, 12, 1)
CAB = ["FECHA", "PROVEEDOR ", "DETALLE", "INGRESOS", "PAGOS", "SALDO", "", "Ingresos Totales", "Pagos totales"]
PROVS = [{"id": 1, "nombre": "ACME SA", "activo": True}, {"id": 2, "nombre": "TEXTIL UNO", "activo": False},
         {"id": 3, "nombre": "HILOS SRL", "activo": True}]


def serie(iso):
    return (dt.date.fromisoformat(iso) - dt.date(1899, 12, 30)).days


def hoja(filas, totales=None):
    values = [CAB] + [[serie(f) if f else "", p, d, i, g] for f, p, d, i, g in filas]
    num = lambda x: x if isinstance(x, (int, float)) else 0
    ti, tp = totales or (sum(num(f[3]) for f in filas), sum(num(f[4]) for f in filas))
    if len(values) > 1:
        values[1] = values[1] + ["", "", ti, tp]
    return core.leer_planilla(values, HOY)


def mov(i, fecha, prov, detalle, ingreso=0, pago=0, origen="planilla", **extra):
    pid = next((p["id"] for p in PROVS if p["nombre"] == prov), 99)
    tipo, _ = core.clasificar(detalle, ingreso, pago)
    return {"id": i, "proveedor_id": pid, "proveedor": prov, "fecha": fecha, "detalle": detalle, "tipo": tipo,
            "numero": core.numero_de(detalle), "ingreso": ingreso, "pago": pago, "origen": origen,
            "orden_original": i + 1, "oc_id": None, "recepcion_id": None, "control_estado": "sin_control",
            "cheque_cobrado": None, **extra}


BASE_FILAS = [("2026-11-01", "ACME SA", "FC-0001 00000010", 1000.5, 0),
              ("2026-11-02", "ACME SA", "PAGO", 0, 400),
              ("2026-11-03", "HILOS SRL", "NC-", 0, 25)]


def base():
    return [mov(1, "2026-11-01", "ACME SA", "FC-0001 00000010", 1000.5),
            mov(2, "2026-11-02", "ACME SA", "PAGO", pago=400),
            mov(3, "2026-11-03", "HILOS SRL", "NC-", pago=25)]


def calc(filas, movs, **kw):
    return core.calcular(hoja(filas), movs, PROVS, **kw)


def aplicar(plan, movs):
    """Lo mismo que hace cc_planilla_aplicar, en memoria."""
    quedan = {m["id"]: dict(m) for m in movs if m["id"] not in {b["id"] for b in plan.borrar}}
    for c in plan.actualizar:
        quedan[c["id"]].update({k: v for k, v in c.items() if k != "antes"})
    siguiente = max([m["id"] for m in movs] or [0]) + 1
    for n, c in enumerate(plan.insertar):
        quedan[siguiente + n] = {**c, "id": siguiente + n, "origen": "planilla"}
    return list(quedan.values())


def test_importes_y_fechas():
    assert core.leer_importe(" $1.234.567,89") == Decimal("1234567.89")
    assert core.leer_importe("- $4,40") == Decimal("-4.40")
    assert core.leer_importe("585.900,00") == Decimal("585900.00")
    assert core.leer_importe(1000.005) == Decimal("1000.01")
    assert core.leer_importe("") == 0
    assert core.leer_importe("1500.50") is None  # formato ambiguo: no se adivina
    assert core.leer_importe("mil") is None
    assert core.leer_fecha("1/09/2026") == dt.date(2026, 9, 1)
    assert core.leer_fecha(45440) == dt.date(2024, 5, 28)
    assert core.leer_fecha("31/02/2026") is None


def test_tipos():
    assert core.clasificar("PAGO ECHEQ 30", 0, 10) == ("pago", None)
    assert core.clasificar("CHEQUE RECHAZADO", 10, 0) == ("pago", "cheque")
    assert core.clasificar("NC-00018 1", 0, 10) == ("nota_credito", None)
    assert core.clasificar("ND", 10, 0) == ("nota_debito", None)
    assert core.clasificar("SALDO A FAVOR", 0, 10) == ("ajuste", None)
    assert core.clasificar("SALDO AL 31/07", 10, 0) == ("saldo_inicial", None)
    assert core.clasificar("FC-1", 10, 0) == ("comprobante", None)
    assert core.clasificar("Transferencia", 0, 10) == ("pago", None)


def test_sin_cambios():
    p = calc(BASE_FILAS, base())
    assert p.iguales == 3 and not p.hay_cambios and not p.frenos


def test_filas_intercaladas_no_mueven_nada():
    filas = [BASE_FILAS[0], ("2026-11-01", "HILOS SRL", "FC-0002 00000099", 70, 0)] + BASE_FILAS[1:]
    p = calc(filas, base())
    assert p.iguales == 3 and len(p.insertar) == 1 and not p.borrar and not p.actualizar


def test_correccion_conserva_id_y_vinculos():
    movs = base()
    movs[0]["oc_id"] = 7
    p = calc([("2026-11-01", "ACME SA", "FC-0001 00000010", 1200, 0)] + BASE_FILAS[1:], movs)
    assert [c["id"] for c in p.actualizar] == [1] and not p.insertar and not p.borrar
    assert p.actualizar[0]["ingreso"] == 1200 and "oc_id" not in p.actualizar[0]


def test_correccion_de_proveedor_fecha_e_importe_de_pago():
    filas = [("2026-11-01", "HILOS SRL", "FC-0001 00000010", 1000.5, 0),   # proveedor corregido
             ("2026-11-02", "ACME SA", "PAGO", 0, 450),                     # importe del pago corregido
             ("2026-11-08", "HILOS SRL", "NC-", 0, 25)]                     # fecha corregida
    p = calc(filas, base())
    assert sorted(c["id"] for c in p.actualizar) == [1, 2, 3] and not p.insertar and not p.borrar


def test_comprobante_reescrito_y_con_otra_fecha_se_corrige():
    p = calc([("2026-05-01", "ACME SA", "FC-00001 00000010", 1000.5, 0)] + BASE_FILAS[1:], base())
    assert [c["id"] for c in p.actualizar] == [1] and not p.insertar and not p.borrar


def test_borrado():
    p = calc(BASE_FILAS[:2], base(), limites={"minimo_filas": Decimal(0)})
    assert [m["id"] for m in p.borrar] == [3] and not p.frenos


def test_borrado_con_vinculo_se_conserva():
    movs = base()
    movs[2]["recepcion_id"] = "abc"
    p = calc(BASE_FILAS[:2], movs, limites={"minimo_filas": Decimal(0)})
    assert not p.borrar and p.retenidas[0][0]["id"] == 3
    assert core.avisos(p)[0]["tipo"] == "retenida"


def test_filas_iguales_repetidas_se_cuentan_las_dos():
    filas = BASE_FILAS + [BASE_FILAS[1]]
    p = calc(filas, base())
    assert len(p.insertar) == 1 and p.iguales == 3


def test_lo_cargado_a_mano_no_se_duplica():
    movs = base() + [mov(9, "2026-11-10", "HILOS SRL", "FC 40-1635", 500, origen="app")]
    # mismo comprobante escrito distinto, con otra fecha
    p = calc(BASE_FILAS + [("2026-11-14", "HILOS SRL", "FC-0040 00001635", 500, 0)], movs)
    assert not p.insertar and not p.borrar and len(p.ya_en_panel) == 1 and not core.avisos(p)
    # mismo comprobante con otro importe: se cuenta el del panel y se avisa
    p = calc(BASE_FILAS + [("2026-11-14", "HILOS SRL", "FC-0040 00001635", 580, 0)], movs)
    assert not p.insertar and core.avisos(p)[0]["tipo"] == "distinta_panel"


def test_pago_a_mano_por_monto_y_fecha():
    movs = base() + [mov(9, "2026-11-10", "ACME SA", "Pago", pago=900, origen="app")]
    p = calc(BASE_FILAS + [("2026-11-12", "ACME SA", "PAGO", 0, 900)], movs)
    assert not p.insertar and len(p.ya_en_panel) == 1
    p = calc(BASE_FILAS + [("2026-11-20", "ACME SA", "PAGO", 0, 900)], movs)  # diez días: es otro pago
    assert len(p.insertar) == 1 and not p.ya_en_panel


def test_si_se_carga_a_mano_algo_ya_sincronizado_queda_uno():
    movs = base() + [mov(9, "2026-11-02", "ACME SA", "Pago", pago=400, origen="app")]
    p = calc(BASE_FILAS, movs)
    assert [m["id"] for m in p.borrar] == [2] and not p.insertar


def test_otro_movimiento_a_mano_no_se_toca():
    movs = base() + [mov(9, "2026-11-19", "ACME SA", "FC test", 1, origen="app")]
    p = calc(BASE_FILAS, movs)
    assert not p.hay_cambios and not p.ya_en_panel


def test_fila_a_medio_escribir_no_borra():
    filas = BASE_FILAS[:1] + [("2026-11-02", "ACME SA", "PAGO", 0, "")] + BASE_FILAS[2:]
    p = calc(filas, base())
    assert not p.borrar and not p.insertar and p.retenidas[0][0]["id"] == 2 and len(p.incompletas) == 1
    filas = BASE_FILAS[:1] + [("2026-11-02", "", "PAGO", 0, 400)] + BASE_FILAS[2:]
    p = calc(filas, base())
    assert not p.borrar and p.retenidas[0][0]["id"] == 2


def test_fecha_mal_tipeada_no_entra():
    p = calc(BASE_FILAS + [("2062-11-02", "ACME SA", "PAGO", 0, 7)], base())
    assert not p.insertar and p.incompletas[0].problema == "fecha fuera de rango"


def test_proveedor_nuevo_alias_y_reactivacion():
    filas = BASE_FILAS + [("2026-11-20", "Nuevo  Prov P", "P-12", 10, 0), ("2026-11-21", "ACME S.A.", "PAGO", 0, 5),
                          ("2026-11-22", "textil uno", "FC-1", 3, 0)]
    p = calc(filas, base(), alias={"ACME S.A.": "ACME SA"})
    assert p.proveedores_nuevos == [{"nombre": "NUEVO PROV P", "grupo": "NUEVO PROV"}]
    assert {c["proveedor"] for c in p.insertar} == {"NUEVO PROV P", "ACME SA", "TEXTIL UNO"}
    assert p.reactivar == ["TEXTIL UNO"]


def test_totales_con_muchos_decimales_cierran():
    filas = [("2026-11-01", "ACME SA", f"FC-0001 {i:08d}", 10.004, 0) for i in range(1, 401)]
    assert not [f for f in calc(filas, []).frenos if f["grave"]]


def test_totales_que_no_cierran_frenan_sin_forzar():
    lectura = core.leer_planilla([CAB, [serie("2026-11-01"), "ACME SA", "FC", 10, 0, "", "", 999, 0]], HOY)
    p = core.calcular(lectura, [], PROVS)
    assert core.bloquea(p.frenos) and core.bloquea(p.frenos, forzar=True)


def test_columnas_cambiadas_y_planilla_vacia():
    assert core.bloquea(core.calcular(core.leer_planilla([["A", "B"]], HOY), base(), PROVS).frenos, True)
    assert core.bloquea(core.calcular(core.leer_planilla([], HOY), base(), PROVS).frenos, True)


def test_muchas_bajas_frenan_y_se_pueden_forzar():
    muchos = [mov(i, "2026-11-01", "ACME SA", f"FC-0001 {i:08d}", 10) for i in range(1, 201)]
    filas = [(m["fecha"], m["proveedor"], m["detalle"], 10, 0) for m in muchos[:150]]
    p = calc(filas, muchos)
    assert len(p.borrar) == 50 and core.bloquea(p.frenos) and not core.bloquea(p.frenos, forzar=True)


def test_aplicar_dos_veces_no_cambia_nada_y_el_saldo_coincide():
    movs = base() + [mov(9, "2026-11-19", "ACME SA", "FC test", 1, origen="app")]
    filas = [("2026-11-01", "ACME SA", "FC-0001 00000010", 1200, 0), BASE_FILAS[1],
             ("2026-11-05", "HILOS SRL", "FC-0002 00000500", 80, 0), ("2026-11-06", "NUEVO", "PAGO", 0, 30)]
    p = calc(filas, movs, limites={"minimo_filas": Decimal(0)})
    assert core.saldo_despues(movs, p) == Decimal("1200") - 400 + 80 - 30 + 1
    nuevos = aplicar(p, movs)
    otra = core.calcular(hoja(filas), nuevos, PROVS + [{"id": 4, "nombre": "NUEVO", "activo": True}])
    assert not otra.hay_cambios and not otra.proveedores_nuevos and otra.iguales == 4


def test_pedido_a_la_base():
    movs = base()
    p = calc(BASE_FILAS + [("2026-11-20", "ACME SA", "PAGO", 0, 0.1)], movs)
    pedido = core.pedido_aplicar(p, movs)
    assert pedido["huella"] == {"n": 3, "ingreso": "1000.50", "pago": "425.00", "max_id": 3}
    assert pedido["insertar"][0]["pago"] == "0.10" and pedido["borrar"] == []


if __name__ == "__main__":
    pruebas = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    for _, f in pruebas:
        f()
    print(f"OK · {len(pruebas)} pruebas")
