"""
reposicion/admin_planilla_core.py — reglas puras para leer la planilla de administración (Google Sheets: Hoja1 = a
pagar, FINALIZADO = pagado) y compararla con la Agenda de pagos (cf_compromisos). Sin red ni base: se prueba con
`python3 -m reposicion.tests.test_admin_planilla`. La sincronización está en admin_planilla_sync.py; calcular() arma
el plan (qué se agrega, cambia o anula en la Agenda de pagos).

Reglas acordadas con el usuario (3/12 y 9/12/2026):
- La planilla manda sobre la Agenda: lo que está en Hoja1 queda pendiente, lo que pasó a FINALIZADO queda pagado y lo
  que desaparece se anula. Los pagos que ya estaban en la Agenda (cheques de la planilla vieja o cargados a mano) se
  reconocen por importe y fecha y pasan a seguir a la planilla, sin duplicarse.
- No entran: Mercado Libre/MercadoPago, Tienda Nube, Google y Meta (el Cashflow ya los ve por otro lado) ni lo
  marcado "Socio" (son de los socios).
- Sin fecha (la planilla pone 1/1/2000): estado 'sin_fecha', el Cashflow los muestra aparte.
- Un pago que coincide con un costo que se repite (alquiler, sueldos, seguros...) reemplaza en el Cashflow la
  estimación de ese costo en ese mes (recurrente_id).
- MAURO = Ninja Flex (logística).
"""

import datetime as dt
import re
import unicodedata

from reposicion.cc_planilla_core import leer_fecha, leer_importe, limpio

ENCABEZADO = ["FECHA", "PROVEEDOR", "MEDIO DE PAGO", "IMPUTACION", "MONTO"]
SIN_FECHA_HASTA = dt.date(2001, 1, 1)  # la planilla usa 1/1/2000 para "a definir"

IMPUTACIONES = {
    "mercaderia": "mercaderia", "compra fc": "mercaderia", "insumos": "mercaderia",
    "prestamo fciero": "prestamo", "impuestos": "impuestos", "alquiler": "alquiler", "sueldos": "sueldos",
    "servicios (agua, luz, etc)": "servicios", "honorarios servicios": "servicios", "seguros": "servicios",
    "gastos de administracion": "otro", "otros": "otro", "logistica": "logistica",
    "publicidad y marketing": "publicidad", "socio": "socio", "mercadopago": "mercadopago",
}
NO_ENTRAN = {"socio"}  # imputaciones que no van a la Agenda (decisión del usuario, 9/12/2026)

# Pagos que el Cashflow ya ve por otro lado: no se vuelven a sumar.
YA_CONTADOS = (
    ("mercadopago", None, "el pago a Mercado Libre ya se ve en MercadoPago"),
    ("logistica", r"TIENDA ?NUBE", "Tienda Nube ya está en «Envíos Tienda Nube»"),
    ("publicidad", r"GOOGLE|FACEBOOK|\bMETA\b", "Google y Meta ya están en «Publicidad»"),
)

# Costo que se repite (concepto en Costos) -> cómo figura en la planilla. Si la planilla tiene ese pago en un mes,
# reemplaza la estimación de Costos de ese mes; si no lo tiene, queda la estimación.
RECURRENTES = {
    "Alquiler Lacroze 4144": r"^ALQUILER LACROZE",
    "Consultores M&B": r"CONSULTORES M ?& ?B",
    "Estudio Tarlovsky": r"TARLOVSKY",
    "Zeta Logística": r"^ZETA",
    "Moratoria IIBB": r"MORATORIA IIBB",
    "Mis Facilidades": r"MIS FACILIDADES",
    "AGIP Lacroze": r"^AGIP LACROZE",
    "Sofía Ellauri": r"ELLAURI|^SOFIA",
    "Delfina Morido": r"MORIDO|^DELFINA",
    "Bianca Zunino": r"ZUNINO",
    "Julián Suss": r"JULIAN SUSS",
    "Swiss Medical": r"SWISS MEDICAL",
    "Seguro depósito": r"^SEGURO DEPOSITO",
    "Seguro Lacroze": r"^SEGURO LACROZE",
    "Seguro agregado Lacroze": r"^SEGURO AGREGADO LACROZE",
    "Expensas Lacroze": r"^EXPENSAS LACROZE",
    "Ascensor": r"^ASCENSOR",
    "Alarma ADT": r"^ADT\b",
    "Metrogas": r"METROGAS",
    "Sueldos (transferencia)": r"^(SUELDOS|AGUINALDOS) BLANCO",
    "Sueldos (efectivo)": r"^(SUELDOS|AGUINALDOS) B\b",
    "Cargas sociales (VEP)": r"^CARGAS SOCIALES",
    "OSECAC": r"^OSECAC",
    "SEC (sindicato)": r"^SEC\b",
    "La Estrella": r"^LA ESTRELLA",
    "INACAP": r"^INACAP",
    "FAECYS": r"^FAECYS",
}


def sin_tildes(texto):
    return "".join(c for c in unicodedata.normalize("NFD", limpio(texto)) if unicodedata.category(c) != "Mn")


def imputacion_de(texto):
    """Devuelve (imputación, conocida)."""
    t = sin_tildes(texto).lower()
    return IMPUTACIONES.get(t, "otro"), t in IMPUTACIONES


def medio_de(texto):
    """Devuelve (medio, banco, sin_emitir). Un «HACER ECHEQ» o «A DEFINIR» todavía no es un cheque: no se debita solo."""
    t = sin_tildes(texto).upper()
    banco = next((b for patron, b in ((r"FRANCES|BBVA", "BBVA"), (r"CREDICOOP", "Credicoop"), (r"GALICIA", "Galicia"),
                                      (r"\bMP\b|MERCADO ?PAGO", "MercadoPago")) if re.search(patron, t)), None)
    if t.startswith("HACER") or t in ("", "A DEFINIR"):
        return "otro", banco, True
    if "ECHEQ" in t:
        return "echeq", banco, False
    if "CHEQUE" in t or "CHQ" in t:
        return "cheque", banco, False
    if "TRANSF" in t:
        return "transferencia", banco, False
    if "DEBITO" in t:
        return "debito", banco, False
    if "CASH" in t:
        return "efectivo", banco, False
    return "otro", banco, False


def ya_contado(imputacion, beneficiario):
    nombre = sin_tildes(beneficiario).upper()
    for imp, patron, motivo in YA_CONTADOS:
        if imp == imputacion and (patron is None or re.search(patron, nombre)):
            return motivo
    return None


def recurrente_de(beneficiario):
    nombre = sin_tildes(beneficiario).upper()
    return next((k for k, patron in RECURRENTES.items() if re.search(patron, nombre)), None)


def regla_de(concepto, reglas):
    """La regla de Costos (cc_costos_recurrentes) cuyo concepto empieza con el nombre conocido."""
    n = sin_tildes(concepto).lower()
    candidatas = [r for r in reglas if sin_tildes(r["concepto"]).lower().startswith(n)]
    return candidatas[0] if candidatas else None


def leer_pestania(values):
    """`values` = A1:H de Hoja1 o A1:I de FINALIZADO. Devuelve (pagos, problemas)."""
    cab = [sin_tildes(c).upper() for c in (values[0] if values else [])][:5]
    if cab != ENCABEZADO:
        raise ValueError(f"Los encabezados de la planilla cambiaron: {cab}")
    pagos, problemas = [], []
    for n, r in enumerate(values[1:], start=2):
        f, nombre, medio, imp, monto = (list(r) + [""] * 5)[:5]
        if not limpio(nombre) and not limpio(monto):
            continue
        importe, fecha = leer_importe(monto), leer_fecha(f)
        if importe is not None and importe == 0:
            continue  # separadores ("NO INGRESAR MAS PAGOS...") y renglones vacíos
        if importe is None or importe < 0 or fecha is None or not limpio(nombre):
            problemas.append({"fila": n, "fecha": limpio(f), "beneficiario": limpio(nombre), "monto": limpio(monto)})
            continue
        imputacion, conocida = imputacion_de(imp)
        medio_, banco, sin_emitir = medio_de(medio)
        pagos.append({
            "fila": n, "fecha": None if fecha < SIN_FECHA_HASTA else fecha, "beneficiario": limpio(nombre),
            "imputacion": imputacion, "imputacion_planilla": limpio(imp), "imputacion_conocida": conocida,
            "medio": medio_, "medio_planilla": limpio(medio), "banco": banco, "sin_emitir": sin_emitir,
            "monto": importe,
        })
    return pagos, problemas


_COMUNES = {"SRL", "SA", "S", "A", "R", "L", "APROX", "THE", "DE", "Y"}


def _palabras(nombre):
    return {p for p in re.findall(r"[A-Z]{3,}", sin_tildes(nombre).upper()) if p not in _COMUNES}


def mismo_nombre(a, b):
    return bool(_palabras(a) & _palabras(b))


def comparar(agenda, a_pagar, pagados):
    """Cruza lo pendiente de la Agenda con la planilla, de a uno: mismo importe (±$1) y fecha cercana.

    agenda = filas de cf_compromisos pendientes (fecha date, beneficiario, monto Decimal).
    """
    libres_a, libres_p = list(a_pagar), list(pagados)
    res = {"coinciden": [], "cambian_fecha": [], "pagados": [], "no_estan": [], "nuevos": []}
    pendientes = list(agenda)

    def pasada(destino, libres, condicion):
        pares = []
        for i, c in enumerate(pendientes):
            for j, p in enumerate(libres):
                if p["fecha"] and abs(c["monto"] - p["monto"]) <= 1:
                    dias = abs((c["fecha"] - p["fecha"]).days)
                    if condicion(c, p, dias):
                        pares.append((dias, not mismo_nombre(c["beneficiario"], p["beneficiario"]), i, j))
        usados_i, usados_j = set(), set()
        for _, _, i, j in sorted(pares):
            if i in usados_i or j in usados_j:
                continue
            usados_i.add(i)
            usados_j.add(j)
            res[destino].append((pendientes[i], libres[j]))
        pendientes[:] = [c for i, c in enumerate(pendientes) if i not in usados_i]
        libres[:] = [p for j, p in enumerate(libres) if j not in usados_j]

    pasada("coinciden", libres_a, lambda c, p, d: d == 0)
    pasada("pagados", libres_p, lambda c, p, d: d <= 7 and (d <= 2 or mismo_nombre(c["beneficiario"], p["beneficiario"])))
    pasada("cambian_fecha", libres_a, lambda c, p, d: mismo_nombre(c["beneficiario"], p["beneficiario"]) and d <= 60)
    res["no_estan"] = pendientes
    res["nuevos"] = libres_a
    return res


# ---------------------------------------------------------------------------------------------------------------
# Plan de sincronización
# ---------------------------------------------------------------------------------------------------------------

FECHA_SIN = dt.date(2000, 1, 1)          # fecha con la que se guarda lo "sin fecha" (columna obligatoria)
PAGADOS_DESDE = dt.date(2000, 1, 1)      # FINALIZADO entra entero (toda la historia, pedido del usuario 9/12/2026)
CASHFLOW_DESDE = dt.date(2026, 11, 1)    # el Cashflow ignora lo pagado de la planilla antes de esto (ver cashflow.html)
TOPE_ANULADOS = 40                       # más anulaciones que esto en una corrida frena (salvo --forzar)
TOPE_CAMBIOS = 150                       # idem para altas + reconocidos + cambios
CAMPOS = ("fecha", "beneficiario", "imputacion", "medio", "banco", "monto", "estado", "recurrente_id", "nota")


def _clave_base(p):
    fecha = p["fecha"].isoformat() if p["fecha"] else "sin"
    return f"admin|{fecha}|{re.sub(r'[^A-Z0-9]+', ' ', sin_tildes(p['beneficiario']).upper()).strip()}|{p['monto']}"


def regla_vigente(nombre, reglas, mes):
    """La regla de Costos de ese concepto vigente en `mes` (date del día 1)."""
    n = sin_tildes(nombre).lower()
    for r in sorted(reglas, key=lambda r: str(r["desde"]), reverse=True):
        if not sin_tildes(r["concepto"]).lower().startswith(n):
            continue
        desde, hasta = str(r["desde"])[:10], (str(r["hasta"])[:10] if r.get("hasta") else None)
        if desde <= mes.isoformat() and (hasta is None or hasta >= mes.isoformat()):
            return r
    return None


def proveedor_de(beneficiario, proveedores):
    """El proveedor del panel con nombre parecido, solo si hay uno solo."""
    c = [p for p in proveedores if mismo_nombre(beneficiario, p["nombre"])]
    return c[0]["id"] if len(c) == 1 else None


def objetivos(hoja1, finalizado, reglas, proveedores):
    """Filas que la Agenda tiene que tener según la planilla. Devuelve (filas, excluidas por motivo)."""
    filas, excluidas, vistos = [], {}, {}
    for pestania, pagos in (("hoja1", hoja1), ("finalizado", finalizado)):
        for p in pagos:
            motivo = ya_contado(p["imputacion"], p["beneficiario"]) or (
                "Socio: no entra" if p["imputacion"] in NO_ENTRAN else None)
            if motivo:
                excluidas[motivo] = excluidas.get(motivo, 0) + 1
                continue
            base = _clave_base(p)
            vistos[base] = vistos.get(base, 0) + 1
            fecha = p["fecha"]
            if pestania == "finalizado":
                estado = "pagado"
            else:
                estado = "pendiente" if fecha else "sin_fecha"
            regla = None
            nombre_rec = recurrente_de(p["beneficiario"])
            if nombre_rec and fecha:
                regla = regla_vigente(nombre_rec, reglas, fecha.replace(day=1))
            imputacion = p["imputacion"] if p["imputacion"] not in ("mercadopago",) else "otro"
            filas.append({
                "clave_origen": f"{base}|{vistos[base]}", "pestania": pestania, "fila": p["fila"],
                "fecha": fecha or FECHA_SIN, "tiene_fecha": bool(fecha), "beneficiario": p["beneficiario"],
                "imputacion": imputacion, "medio": p["medio"], "banco": p["banco"], "monto": p["monto"],
                "estado": estado, "recurrente_id": regla["id"] if regla else None,
                "nota": f"Planilla de administración: {p['medio_planilla'] or 'sin medio'}"[:300],
                "proveedor_id": proveedor_de(p["beneficiario"], proveedores) if imputacion == "mercaderia" else None,
            })
    return filas, excluidas


def _norm(v):
    if isinstance(v, dt.date):
        return v.isoformat()
    if v is None:
        return None
    if isinstance(v, (int, float)) or hasattr(v, "quantize"):
        return f"{float(v):.2f}"
    return str(v)


def _distinto(fila_base, objetivo):
    return [c for c in CAMPOS if c != "recurrente_id" and _norm(fila_base.get(c)) != _norm(objetivo.get(c))] + (
        ["recurrente_id"] if (fila_base.get("recurrente_id") or None) != (objetivo.get("recurrente_id") or None) else [])


def calcular(hoja1, finalizado, agenda, reglas, proveedores, hoy, pagados_desde=None):
    """Plan para que la Agenda (cf_compromisos) siga a la planilla.

    agenda = filas de cf_compromisos (todas menos las anuladas que no son de la planilla), con fecha date y monto Decimal.
    Devuelve dict con insertar, reconocer (pagos que ya estaban en la Agenda y pasan a seguir a la planilla),
    actualizar, anular, sin_reconocer (pendientes de la Agenda que no están en la planilla), excluidas y frenos.
    """
    inicio = pagados_desde or PAGADOS_DESDE
    filas, excluidas = objetivos(hoja1, finalizado, reglas, proveedores)
    propias = {a["clave_origen"]: a for a in agenda if a.get("origen") == "admin" and a.get("clave_origen")}
    otras = [a for a in agenda if a.get("origen") != "admin" and a["estado"] == "pendiente"]
    # Lo ya pagado que estaba en la Agenda (cheques viejos cargados antes): no se toca, pero tampoco se duplica.
    ya_pagadas = [a for a in agenda if a.get("origen") != "admin" and a["estado"] == "pagado"]

    plan = {"insertar": [], "reconocer": [], "actualizar": [], "anular": [], "sin_reconocer": [],
            "excluidas": excluidas, "iguales": 0, "frenos": []}
    claves = {f["clave_origen"] for f in filas}

    # 1) Las que ya siguen a la planilla: se corrigen si cambió algo.
    for f in filas:
        a = propias.get(f["clave_origen"])
        if a is None:
            continue
        cambios = _distinto(a, f)
        if cambios:
            plan["actualizar"].append({"id": a["id"], "antes": a, "nueva": f, "campos": cambios})
        else:
            plan["iguales"] += 1

    # 2) Las nuevas de la planilla: primero se busca si ya estaban en la Agenda (cheques viejos, cargadas a mano).
    nuevas_h = [f for f in filas if f["clave_origen"] not in propias and f["pestania"] == "hoja1"]
    nuevas_f = [f for f in filas if f["clave_origen"] not in propias and f["pestania"] == "finalizado"]
    piso = min((a["fecha"] for a in otras), default=inicio) - dt.timedelta(days=10)
    con_fecha = [dict(f, fecha=f["fecha"]) for f in nuevas_h if f["tiene_fecha"]]
    pagables = [f for f in nuevas_f if f["fecha"] >= piso]
    res = comparar(otras, con_fecha, pagables)
    usadas = set()
    for grupo in ("coinciden", "cambian_fecha", "pagados"):
        for a, f in res[grupo]:
            plan["reconocer"].append({"id": a["id"], "antes": a, "nueva": f, "como": grupo})
            usadas.add(f["clave_origen"])
    plan["sin_reconocer"] = res["no_estan"]
    resto_f = [f for f in nuevas_f if f["clave_origen"] not in usadas]
    for _, f in comparar(ya_pagadas, [], resto_f)["pagados"]:
        usadas.add(f["clave_origen"])
        plan["iguales"] += 1
    for f in nuevas_h + nuevas_f:
        if f["clave_origen"] in usadas:
            continue
        if f["pestania"] == "finalizado" and f["fecha"] < inicio:
            continue  # pagos viejos: el Cashflow ya los tiene por lo real
        plan["insertar"].append(f)

    # 3) Las que siguen a la planilla y ya no están: se anulan (lo pagado de meses anteriores no se toca).
    for clave, a in propias.items():
        if clave in claves or a["estado"] == "anulado":
            continue
        if a["estado"] == "pagado" and a["fecha"] < inicio:
            continue
        plan["anular"].append(a)

    if len(plan["anular"]) > TOPE_ANULADOS:
        plan["frenos"].append({"tipo": "cantidad", "texto": f"Se anularían {len(plan['anular'])} pagos (tope {TOPE_ANULADOS})."})
    n = len(plan["insertar"]) + len(plan["reconocer"]) + len(plan["actualizar"])
    if n > TOPE_CAMBIOS:
        plan["frenos"].append({"tipo": "cantidad", "texto": f"Cambiarían {n} pagos de la Agenda (tope {TOPE_CAMBIOS})."})
    return plan


def fila_base(f, hoy, antes=None):
    """Fila de cf_compromisos lista para guardar a partir de un objetivo."""
    estado_fecha = antes.get("estado_fecha") if antes else None
    if f["estado"] in ("pagado",) and (not antes or antes.get("estado") != f["estado"]):
        estado_fecha = hoy.isoformat()
    if f["estado"] in ("pendiente", "sin_fecha"):
        estado_fecha = None
    return {
        "fecha": f["fecha"].isoformat(), "beneficiario": f["beneficiario"][:200], "imputacion": f["imputacion"],
        "medio": f["medio"], "banco": f["banco"], "monto": str(f["monto"]), "estado": f["estado"],
        "estado_fecha": str(estado_fecha)[:10] if estado_fecha else None, "nota": f["nota"], "origen": "admin",
        "clave_origen": f["clave_origen"], "recurrente_id": f["recurrente_id"], "proveedor_id": f["proveedor_id"],
    }


def pedido_aplicar(plan, hoy):
    insertar = [fila_base(f, hoy) for f in plan["insertar"]]
    actualizar = [dict(fila_base(c["nueva"], hoy, c["antes"]), id=c["id"]) for c in plan["actualizar"] + plan["reconocer"]]
    anular = [a["id"] for a in plan["anular"]]
    return {"insertar": insertar, "actualizar": actualizar, "anular": anular}


def resumen(plan):
    """Cantidades y avisos sin nombres ni importes (para la tabla de corridas y el registro público)."""
    return {
        "nuevas": len(plan["insertar"]), "reconocidas": len(plan["reconocer"]),
        "corregidas": len(plan["actualizar"]), "anuladas": len(plan["anular"]),
        "sin_reconocer": len(plan["sin_reconocer"]), "iguales": plan["iguales"],
    }


def avisos(plan):
    """Lo que conviene mirar a mano (va a la base, no al registro público)."""
    out = [{"motivo": "Está en la Agenda pero no en la planilla", "fecha": a["fecha"].isoformat(),
            "beneficiario": a["beneficiario"], "importe": str(a["monto"])} for a in plan["sin_reconocer"]]
    out += [{"motivo": "Sin fecha en la planilla", "fecha": None, "beneficiario": f["beneficiario"],
             "importe": str(f["monto"])} for f in plan["insertar"] if not f["tiene_fecha"]]
    return out
