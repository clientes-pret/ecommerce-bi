"""python3 -m reposicion.tests.test_admin_planilla"""

import datetime as dt
from decimal import Decimal

from reposicion import admin_planilla_core as core

CAB = ["FECHA", "PROVEEDOR", "MEDIO DE PAGO", "IMPUTACION", "MONTO"]


def test_lectura():
    pagos, problemas = core.leer_pestania([
        CAB,
        ["1/1/2000", "LUNA BONITA", "A DEFINIR", "Mercaderia", " $70.325.656,80"],
        ["04/12/2026", "SUELDOS BLANCO ", "X FRANCES", "Sueldos", " $8.584.538,00"],
        ["27/12/2026", "NO INGRESAR MAS PAGOS DESDE AQUI", "", "", " $0,00"],
        ["18/12/2026", "TINTA FINA S.A", "CHEQUE CREDICOOP FISICO", "Compra FC", " $5.227.303,80"],
        ["x", "ROTA", "", "Otros", " $10,00"],
    ])
    assert [p["imputacion"] for p in pagos] == ["mercaderia", "sueldos", "mercaderia"]
    assert pagos[0]["fecha"] is None and pagos[0]["sin_emitir"]
    assert pagos[2]["medio"] == "cheque" and pagos[2]["banco"] == "Credicoop"
    assert len(problemas) == 1


def test_medios():
    assert core.medio_de("HACER ECHEQ") == ("otro", None, True)
    assert core.medio_de("ECHEQ FRANCES") == ("echeq", "BBVA", False)
    assert core.medio_de("TRANSERENCIA X FRANCES")[1] == "BBVA"


def test_ya_contados_y_recurrentes():
    assert core.ya_contado("mercadopago", "MERCADO LIBRE aprox")
    assert core.ya_contado("logistica", "TIENDA NUBE aprox")
    assert not core.ya_contado("logistica", "ZETA LOGISTICA aprox")
    assert core.recurrente_de("SUELDOS B ") == "Sueldos (efectivo)"
    assert core.recurrente_de("AGUINALDOS BLANCO APROX") == "Sueldos (transferencia)"
    assert core.recurrente_de("SEC aprox") == "SEC (sindicato)"
    assert core.recurrente_de("SEGURO AGREGADO LACROZE aprox") == "Seguro agregado Lacroze"
    assert core.recurrente_de("EXPENSAS MK aprox") is None


def _p(fecha, nombre, monto):
    return {"fecha": dt.date.fromisoformat(fecha), "beneficiario": nombre, "monto": Decimal(monto)}


def test_comparar():
    agenda = [_p("2026-12-07", "Mulint", "100"), _p("2026-12-14", "Mulint", "100"), _p("2026-11-27", "Carmix", "50"),
              _p("2026-12-11", "Luna Bonita", "70"), _p("2026-12-11", "Viejo", "33")]
    res = core.comparar(
        agenda,
        [_p("2026-12-14", "MULINT S.R.L", "100"), _p("2026-12-07", "MULINT S.R.L", "100"),
         _p("2026-12-18", "LUNA BONITA", "70"), _p("2026-12-20", "NUEVO", "5")],
        [_p("2026-11-27", "INDUSTRIAS CARMIX", "50")])
    assert len(res["coinciden"]) == 2 and all(c["fecha"] == p["fecha"] for c, p in res["coinciden"])
    assert len(res["pagados"]) == 1 and len(res["cambian_fecha"]) == 1
    assert [c["beneficiario"] for c in res["no_estan"]] == ["Viejo"]
    assert [p["beneficiario"] for p in res["nuevos"]] == ["NUEVO"]


def _pago(fila, fecha, nombre, imp, monto, medio="TRANSFERENCIA X FRANCES"):
    pagos, _ = core.leer_pestania([CAB, [fecha, nombre, medio, imp, monto]])
    return dict(pagos[0], fila=fila)


REGLAS = [{"id": 7, "concepto": "Alquiler Lacroze 4144 (transferencia)", "desde": "2026-10-01", "hasta": None},
          {"id": 9, "concepto": "Sueldos (transferencia)", "desde": "2026-10-01", "hasta": "2026-11-01"},
          {"id": 10, "concepto": "Sueldos (transferencia)", "desde": "2026-12-01", "hasta": None}]
HOY = dt.date(2026, 12, 9)


def test_plan_primera_vez():
    hoja1 = [_pago(2, "01/01/2000", "LUNA BONITA", "Mercaderia", " $70,00", "A DEFINIR"),
             _pago(3, "10/12/2026", "MAURO ", "Logistica", " $7.933.200,00", "TRANSFERENCIA X MP"),
             _pago(4, "10/12/2026", "TIENDANUBE ", "Logistica", " $6.515.300,27", "TRANSFERENCIA X MP"),
             _pago(5, "10/12/2026", "ALQUILER LACROZE 4144 ", "Alquiler", " $2.397.793,00"),
             _pago(6, "11/12/2026", "AUTONOMOS planes aprox", "Socio", " $42.000,00"),
             _pago(7, "14/12/2026", "MULINT S.R.L", "Mercaderia", " $100,00", "ECHEQ CREDICOOP"),
             _pago(8, "21/12/2026", "AGUINALDOS BLANCO APROX", "Sueldos", " $4.450.000,00")]
    finalizado = [_pago(2, "04/12/2026", "SUELDOS BLANCO", "Sueldos", " $8.584.538,00"),
                  _pago(3, "23/10/2026", "CDI", "Mercaderia", " $50,00", "ECHEQ CREDICOOP"),
                  _pago(4, "20/09/2026", "VIEJO", "Otros", " $1,00"),
                  _pago(5, "02/03/2025", "CHEQUE VIEJO", "Mercaderia", " $500,00", "ECHEQ CREDICOOP")]
    agenda = [{"id": 1, "fecha": dt.date(2026, 12, 14), "beneficiario": "MULINT S.R.L", "monto": Decimal("100"),
               "estado": "pendiente", "origen": "planilla", "imputacion": "mercaderia"},
              {"id": 2, "fecha": dt.date(2026, 10, 23), "beneficiario": "CDI", "monto": Decimal("50"),
               "estado": "pendiente", "origen": "planilla", "imputacion": "mercaderia"},
              {"id": 3, "fecha": dt.date(2026, 11, 27), "beneficiario": "OTRO", "monto": Decimal("9"),
               "estado": "pendiente", "origen": "manual", "imputacion": "otro"},
              {"id": 4, "fecha": dt.date(2025, 3, 3), "beneficiario": "Cheque viejo", "monto": Decimal("500"),
               "estado": "pagado", "origen": "planilla", "imputacion": "mercaderia"}]
    plan = core.calcular(hoja1, finalizado, agenda, REGLAS, [], HOY)
    nuevas = {f["beneficiario"]: f for f in plan["insertar"]}
    assert set(nuevas) == {"LUNA BONITA", "MAURO", "ALQUILER LACROZE 4144", "AGUINALDOS BLANCO APROX", "SUELDOS BLANCO", "VIEJO"}  # toda la historia; el cheque ya pagado no se duplica
    assert nuevas["LUNA BONITA"]["estado"] == "sin_fecha"
    assert nuevas["MAURO"]["imputacion"] == "logistica" and nuevas["MAURO"]["banco"] == "MercadoPago"
    assert nuevas["ALQUILER LACROZE 4144"]["recurrente_id"] == 7
    assert nuevas["AGUINALDOS BLANCO APROX"]["recurrente_id"] == 10
    assert nuevas["SUELDOS BLANCO"]["estado"] == "pagado"
    como = {c["id"]: (c["como"], c["nueva"]["estado"]) for c in plan["reconocer"]}
    assert como == {1: ("coinciden", "pendiente"), 2: ("pagados", "pagado")}
    assert [a["id"] for a in plan["sin_reconocer"]] == [3]
    assert plan["excluidas"] == {"Tienda Nube ya está en «Envíos Tienda Nube»": 1, "Socio: no entra": 1}
    assert not plan["frenos"]

    # Segunda corrida: lo guardado sigue a la planilla; MULINT pasó a FINALIZADO y AGUINALDOS se borró.
    pedido = core.pedido_aplicar(plan, HOY)
    guardadas = []
    for i, f in enumerate(pedido["insertar"] + pedido["actualizar"]):
        guardadas.append(dict(f, id=f.get("id", 100 + i), fecha=dt.date.fromisoformat(f["fecha"]), monto=Decimal(f["monto"])))
    guardadas.append({"id": 3, "fecha": dt.date(2026, 11, 27), "beneficiario": "OTRO", "monto": Decimal("9"),
                      "estado": "pendiente", "origen": "manual", "imputacion": "otro"})
    guardadas.append(agenda[3])
    hoja1b = [h for h in hoja1 if h["beneficiario"] not in ("MULINT S.R.L", "AGUINALDOS BLANCO APROX")]
    plan2 = core.calcular(hoja1b, finalizado + [dict(hoja1[5], fila=9)], guardadas, REGLAS, [], HOY)
    assert not plan2["insertar"] and not plan2["reconocer"]
    assert [(c["nueva"]["beneficiario"], c["campos"]) for c in plan2["actualizar"]] == [("MULINT S.R.L", ["estado"])]
    assert [a["beneficiario"] for a in plan2["anular"]] == ["AGUINALDOS BLANCO APROX"]


def test_freno_anulaciones():
    agenda = [{"id": i, "fecha": dt.date(2026, 12, 20), "beneficiario": "X", "monto": Decimal(i + 1), "estado": "pendiente",
               "origen": "admin", "clave_origen": f"admin|x|{i}"} for i in range(core.TOPE_ANULADOS + 1)]
    plan = core.calcular([], [], agenda, [], [], HOY)
    assert len(plan["anular"]) == core.TOPE_ANULADOS + 1 and plan["frenos"]


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
