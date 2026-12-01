"""
reposicion/cc_planilla_core.py — reglas puras para sincronizar la planilla de cuenta corriente de proveedores
(Google Sheets, pestaña Hoja1) con cc_movimientos. Sin red ni base: se prueba con
`python3 -m reposicion.tests.test_cc_planilla`.

Reglas de negocio (acordadas el 1/12/2026):
- La planilla manda sobre lo que vino de la planilla (origen='planilla'): lo corregido se corrige y lo borrado se borra.
- Lo cargado a mano en el panel (origen='app') no se toca; si es el mismo movimiento que uno de la planilla, se
  cuenta una sola vez (queda el del panel).
- Si la lectura no cierra con los totales de la planilla, o cambian demasiadas filas juntas, no se aplica nada.

La planilla no tiene un identificador por fila (se intercalan, ordenan y borran filas), así que se cruza por contenido.
"""

import datetime as dt
import re
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

ENCABEZADO = ["FECHA", "PROVEEDOR", "DETALLE", "INGRESOS", "PAGOS"]
CERO = Decimal("0.00")
FECHA_MINIMA = dt.date(2024, 1, 1)
DIAS_A_FUTURO = 7

LIMITES = {
    "borrar": 40,       # bajas en una sola corrida
    "corregir": 300,
    "agregar": 400,
    "con_problema": 20,  # filas de la planilla que no se pueden leer
    "minimo_filas": Decimal("0.97"),  # la planilla no puede traer menos del 97 % de lo ya cargado
}


# ---------------------------------------------------------------- lectura de la planilla

def limpio(texto):
    return re.sub(r"\s+", " ", str(texto if texto is not None else "")).strip()


def clave(texto):
    return limpio(texto).upper()


def dinero(x):
    return Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


_IMPORTE = re.compile(r"^(-)?\$?(-)?(\d{1,3}(?:\.\d{3})+|\d+)(,\d+)?$")


def leer_importe(valor):
    """Número de la planilla → Decimal. Vacío = 0. None = ilegible. Texto solo en formato argentino (1.234,56)."""
    if valor is None or isinstance(valor, bool):
        return CERO if valor is None else None
    if isinstance(valor, (int, float)):
        return dinero(valor)
    s = str(valor).replace("\xa0", "").replace(" ", "")
    if s in ("", "-", "$", "$-"):
        return CERO
    m = _IMPORTE.match(s)
    if not m:
        return None
    n = Decimal(m.group(3).replace(".", "") + (m.group(4) or "").replace(",", "."))
    return dinero(-n if (m.group(1) or m.group(2)) else n)


def leer_fecha(valor):
    """Fecha de la planilla (número de serie de Sheets o texto dd/mm/aaaa) → date. None si no se puede leer."""
    if isinstance(valor, (int, float)) and not isinstance(valor, bool):
        if not 20000 < valor < 90000:
            return None
        return dt.date(1899, 12, 30) + dt.timedelta(days=int(valor))
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})$", limpio(valor))
    if not m:
        return None
    d, mes, a = (int(x) for x in m.groups())
    try:
        return dt.date(a + 2000 if a < 100 else a, mes, d)
    except ValueError:
        return None


@dataclass
class Fila:
    fila: int
    fecha: str = None
    proveedor: str = ""
    detalle: str = ""
    ingreso: Decimal = CERO
    pago: Decimal = CERO
    problema: str = None


@dataclass
class Lectura:
    filas: list
    total_ingresos: Decimal  # lo que dice la celda "Ingresos Totales" de la planilla (H2)
    total_pagos: Decimal     # "Pagos totales" (I2)
    suma_ingresos: Decimal   # lo que sumamos leyendo fila por fila
    suma_pagos: Decimal
    encabezado_ok: bool


def leer_planilla(values, hoy):
    """`values` = rango Hoja1!A1:J (primera fila = encabezados; H2 e I2 = totales)."""
    def celda(r, i):
        return r[i] if i < len(r) else None

    cab = values[0] if values else []
    encabezado_ok = [clave(celda(cab, i)) for i in range(5)] == ENCABEZADO
    segunda = values[1] if len(values) > 1 else []
    total_i, total_p = (None if celda(segunda, i) in (None, "") else leer_importe(celda(segunda, i)) for i in (7, 8))
    # Cuando los valores llegan sin formato, SUM() de la planilla ignora los números escritos como texto.
    sin_formato = any(isinstance(celda(r, 3), (int, float)) for r in values[1:])

    filas, suma_i, suma_p = [], CERO, CERO
    for n, r in enumerate(values[1:], start=2):
        crudo = [celda(r, i) for i in range(5)]
        if all(c is None or limpio(c) == "" for c in crudo):
            continue
        ingreso, pago = leer_importe(crudo[3]), leer_importe(crudo[4])
        for valor, leido, es_ingreso in ((crudo[3], ingreso, True), (crudo[4], pago, False)):
            if leido is None or (sin_formato and isinstance(valor, str)):
                continue
            # se suma el valor tal cual (SUM de la planilla no redondea fila por fila)
            exacto = Decimal(str(valor)) if isinstance(valor, (int, float)) else leido
            if es_ingreso:
                suma_i += exacto
            else:
                suma_p += exacto
        fecha = leer_fecha(crudo[0])
        prov, det = limpio(crudo[1]), limpio(crudo[2])
        sin_importe = ingreso == CERO and pago == CERO
        if sin_importe and not prov and not det:
            continue  # restos de fórmulas o una fecha suelta
        problema = None
        if ingreso is None or pago is None:
            problema = "importe que no se puede leer"
        elif not prov:
            problema = "sin proveedor"
        elif fecha is None:
            problema = "sin fecha o fecha mal escrita"
        elif not FECHA_MINIMA <= fecha <= hoy + dt.timedelta(days=DIAS_A_FUTURO):
            problema = "fecha fuera de rango"
        filas.append(Fila(n, fecha.isoformat() if fecha else None, prov, det,
                          ingreso if ingreso is not None else CERO, pago if pago is not None else CERO, problema))
    return Lectura(filas, total_i, total_p, dinero(suma_i), dinero(suma_p), encabezado_ok)


# ---------------------------------------------------------------- clasificación (igual que la primera importación)

def clasificar(detalle, ingreso, pago):
    """(tipo, medio_pago) de un movimiento nuevo, con el criterio de la importación original."""
    d = clave(detalle)
    if d.startswith(("CHEQUE RECHAZADO", "CHEQES RECHAZADO")):
        return "pago", "cheque"
    if d.startswith(("PAGO", "DEBITO")):
        return "pago", None
    if d.startswith(("TRANSFERENCIA", "ECHEQ", "E-CHEQ", "EFECTIVO")) and pago > 0 and ingreso == 0:
        return "pago", None
    if d.startswith(("SALDO A FAVOR", "AJUSTE", "AUSTE")):
        return "ajuste", None
    if d.startswith("SALDO"):
        return "saldo_inicial", None
    if d.startswith(("NC", "DEVOLUCION", "DESCUENTO")):
        return "nota_credito", None
    if re.match(r"^ND\b", d):
        return "nota_debito", None
    return "comprobante", None


def numero_de(detalle):
    m = re.search(r"\d{4,5}\s+\d{4,}", detalle or "")
    return m.group(0) if m else None


def comprobante(texto):
    """(punto de venta, número) para comparar comprobantes escritos distinto ('0040 00001635' = '40-1635')."""
    grupos = re.findall(r"\d+", texto or "")
    if not grupos or len("".join(grupos)) < 4:
        return None
    return (int(grupos[-2]) if len(grupos) > 1 else None, int(grupos[-1]))


def mismo_comprobante(a, b):
    return bool(a and b and a[1] == b[1] and (a[0] is None or b[0] is None or a[0] == b[0]))


def grupo_de(nombre):
    g = re.sub(r"^(A M|M|A|Z M|Z) ", "", nombre)
    g = re.sub(r" (P|Z)$", "", g)
    return re.sub(r"^IVA ", "", g).strip()


# ---------------------------------------------------------------- cruce

@dataclass
class Plan:
    insertar: list = field(default_factory=list)      # dicts con las columnas del movimiento
    actualizar: list = field(default_factory=list)    # dicts: id + columnas nuevas + 'antes'
    borrar: list = field(default_factory=list)        # movimientos de la base
    iguales: int = 0
    ya_en_panel: list = field(default_factory=list)   # (Fila, movimiento del panel)
    retenidas: list = field(default_factory=list)     # (movimiento, motivo): deberían irse pero se conservan
    incompletas: list = field(default_factory=list)   # Fila que no se puede cargar todavía
    proveedores_nuevos: list = field(default_factory=list)
    reactivar: list = field(default_factory=list)
    frenos: list = field(default_factory=list)

    @property
    def hay_cambios(self):
        return bool(self.insertar or self.actualizar or self.borrar)


def _dias(a, b):
    return abs((dt.date.fromisoformat(a) - dt.date.fromisoformat(b)).days)


def _sentido(ingreso, pago):
    return "ingreso" if ingreso != 0 else "pago" if pago != 0 else "cero"


def _preparar(mov):
    m = dict(mov)
    m["ingreso"], m["pago"] = dinero(m.get("ingreso") or 0), dinero(m.get("pago") or 0)
    m["detalle"] = limpio(m.get("detalle"))
    return m


def _vinculado(m):
    """Tiene trabajo hecho en el panel que se perdería al borrarlo."""
    return bool(m.get("oc_id") or m.get("recepcion_id") or m.get("cheque_cobrado") is not None
                or (m.get("control_estado") or "sin_control") != "sin_control")


def calcular(lectura, movimientos, proveedores, alias=None, limites=None):
    """
    movimientos: filas de cc_movimientos con la clave extra 'proveedor' (nombre).
    proveedores: filas de cc_proveedores (id, nombre, activo).
    alias: {nombre como está en la planilla: nombre del proveedor en el panel}.
    """
    lim = {**LIMITES, **(limites or {})}
    plan = Plan()
    alias = {clave(k): limpio(v) for k, v in (alias or {}).items()}
    conocidos = {clave(p["nombre"]): p for p in proveedores}

    def nombre_panel(nombre):
        nombre = alias.get(clave(nombre), limpio(nombre))
        p = conocidos.get(clave(nombre))
        return p["nombre"] if p else clave(nombre)

    filas = [Fila(**{**f.__dict__, "proveedor": nombre_panel(f.proveedor) if f.proveedor else ""}) for f in lectura.filas]
    validas = [f for f in filas if not f.problema]
    con_problema = [f for f in filas if f.problema]
    base = [_preparar(m) for m in movimientos if m.get("origen") == "planilla"]
    app = sorted((_preparar(m) for m in movimientos if m.get("origen") == "app"), key=lambda m: m["id"])

    # 1) Lo que ya está cargado a mano en el panel se cuenta una sola vez.
    for m in app:
        sentido = _sentido(m["ingreso"], m["pago"])
        nro = comprobante(m.get("numero") or m["detalle"])
        candidatas = []
        for f in validas:
            if clave(f.proveedor) != clave(m["proveedor"]) or _sentido(f.ingreso, f.pago) != sentido or sentido == "cero":
                continue
            nro_f = comprobante(f.detalle)
            igual_nro = sentido == "ingreso" and mismo_comprobante(nro, nro_f)
            igual_monto = abs((f.ingreso - m["ingreso"]) + (f.pago - m["pago"])) <= 1
            dias = _dias(f.fecha, m["fecha"])
            otro_nro = bool(nro and nro_f and not mismo_comprobante(nro, nro_f))
            if (igual_nro and (igual_monto or dias <= 31)) or (igual_monto and dias <= 3 and not otro_nro):
                candidatas.append((not igual_nro, not igual_monto, dias, f.fila, f))
        if candidatas:
            f = min(candidatas, key=lambda c: c[:4])[4]
            validas.remove(f)
            plan.ya_en_panel.append((f, m))

    # 2) Filas idénticas: no se tocan.
    por_contenido = {}
    for m in base:
        por_contenido.setdefault((m["fecha"], clave(m["proveedor"]), m["detalle"], m["ingreso"], m["pago"]), []).append(m)
    sueltas = []
    for f in validas:
        iguales = por_contenido.get((f.fecha, clave(f.proveedor), f.detalle, f.ingreso, f.pago))
        if iguales:
            iguales.sort(key=lambda m: abs((m.get("orden_original") or 0) - f.fila))
            iguales.pop(0)
            plan.iguales += 1
        else:
            sueltas.append(f)
    libres = [m for lista in por_contenido.values() for m in lista]

    # 3) Correcciones: de la regla más segura a la menos segura. Mantienen el id y lo anotado en el panel.
    def prov(f, m):
        return clave(f.proveedor) == clave(m["proveedor"])

    def montos(f, m):
        return f.ingreso == m["ingreso"] and f.pago == m["pago"]

    def con_numero(f, m):
        return f.detalle == m["detalle"] and len(re.findall(r"\d", f.detalle)) >= 6

    def mismo_nro(f, m):  # el mismo comprobante escrito distinto ('0030 00026274' y '00030 00026274')
        return len(re.findall(r"\d", f.detalle)) >= 6 and mismo_comprobante(comprobante(f.detalle), comprobante(m["detalle"]))

    reglas = [
        lambda f, m: prov(f, m) and con_numero(f, m),
        lambda f, m: prov(f, m) and montos(f, m) and mismo_nro(f, m),
        lambda f, m: con_numero(f, m) and montos(f, m),
        lambda f, m: prov(f, m) and f.fecha == m["fecha"] and montos(f, m),
        lambda f, m: f.fecha == m["fecha"] and f.detalle == m["detalle"] and montos(f, m),
        lambda f, m: prov(f, m) and montos(f, m) and _dias(f.fecha, m["fecha"]) <= 10,
        lambda f, m: prov(f, m) and f.fecha == m["fecha"] and f.detalle == m["detalle"]
        and _sentido(f.ingreso, f.pago) == _sentido(m["ingreso"], m["pago"]),
    ]
    for regla in reglas:
        pares = []
        for f in sueltas:
            if f.ingreso == 0 and f.pago == 0:
                continue  # sin importe: no corrige nada
            for m in libres:
                if regla(f, m):
                    dif = abs(f.ingreso - m["ingreso"]) + abs(f.pago - m["pago"])
                    pares.append((_dias(f.fecha, m["fecha"]), dif, abs((m.get("orden_original") or 0) - f.fila), f.fila, m["id"], f, m))
        usadas_f, usados_m = set(), set()
        for *_, fila, mid, f, m in sorted(pares, key=lambda p: p[:5]):
            if fila in usadas_f or mid in usados_m:
                continue
            usadas_f.add(fila)
            usados_m.add(mid)
            tipo, _ = clasificar(f.detalle, f.ingreso, f.pago)
            cambio = {"id": m["id"], "fecha": f.fecha, "proveedor": f.proveedor, "detalle": f.detalle,
                      "ingreso": f.ingreso, "pago": f.pago, "orden_original": f.fila,
                      # el tipo y el número solo cambian si cambió el texto del que salen
                      "tipo": tipo if f.detalle != m["detalle"] else m.get("tipo") or tipo,
                      "numero": numero_de(f.detalle) if f.detalle != m["detalle"] else m.get("numero"),
                      "antes": m}
            plan.actualizar.append(cambio)
        sueltas = [f for f in sueltas if f.fila not in usadas_f]
        libres = [m for m in libres if m["id"] not in usados_m]

    # 4) Una fila a medio escribir (también la que quedó sin importe) no borra el movimiento que ya estaba.
    sin_importe = [f for f in sueltas if f.ingreso == 0 and f.pago == 0]
    sueltas = [f for f in sueltas if f not in sin_importe]
    con_problema += [Fila(**{**f.__dict__, "problema": "sin importe"}) for f in sin_importe]
    for f in con_problema:
        puntajes = []
        for m in libres:
            puntos = sum((f.fecha == m["fecha"], bool(f.proveedor) and prov(f, m),
                          bool(f.detalle) and f.detalle == m["detalle"],
                          (f.ingreso != 0 or f.pago != 0) and montos(f, m)))
            if puntos >= 2:
                puntajes.append((-puntos, abs((m.get("orden_original") or 0) - f.fila), m["id"], m))
        if puntajes:
            m = min(puntajes, key=lambda p: p[:3])[3]
            libres.remove(m)
            plan.retenidas.append((m, f"la fila {f.fila} de la planilla está incompleta ({f.problema})"))
        plan.incompletas.append(f)

    # 5) Lo que queda: bajas y altas.
    for m in sorted(libres, key=lambda m: (m["fecha"], m["id"])):
        if _vinculado(m):
            plan.retenidas.append((m, "ya no está en la planilla, pero tiene una orden de compra, recepción o control en el panel"))
        else:
            plan.borrar.append(m)
    for f in sorted(sueltas, key=lambda f: (f.fecha, f.fila)):
        tipo, medio = clasificar(f.detalle, f.ingreso, f.pago)
        plan.insertar.append({"fecha": f.fecha, "proveedor": f.proveedor, "tipo": tipo, "detalle": f.detalle,
                              "numero": numero_de(f.detalle), "ingreso": f.ingreso, "pago": f.pago,
                              "medio_pago": medio, "orden_original": f.fila})

    usados = {c["proveedor"] for c in plan.insertar + plan.actualizar}
    plan.proveedores_nuevos = [{"nombre": n, "grupo": grupo_de(n)} for n in sorted(usados) if clave(n) not in conocidos]
    plan.reactivar = sorted({c["proveedor"] for c in plan.insertar
                             if clave(c["proveedor"]) in conocidos and not conocidos[clave(c["proveedor"])].get("activo", True)})
    plan.frenos = _frenos(lectura, plan, len(base), len(validas) + len(plan.ya_en_panel), len(con_problema), lim)
    return plan


def _frenos(lectura, plan, en_base, legibles, con_problema, lim):
    """Motivos para no aplicar nada. 'grave' = no se puede forzar."""
    frenos = []

    def freno(texto, grave=False):
        frenos.append({"texto": texto, "grave": grave})

    if not lectura.encabezado_ok:
        freno("Las columnas de la planilla cambiaron (se esperaba FECHA, PROVEEDOR, DETALLE, INGRESOS, PAGOS).", True)
    if lectura.total_ingresos is None or lectura.total_pagos is None:
        freno("No se encontraron los totales de la planilla (Ingresos Totales y Pagos totales).", True)
    # Si los totales vienen redondeados a pesos (lectura con formato) se tolera ese redondeo.
    elif abs(lectura.total_ingresos - lectura.suma_ingresos) > 1 or abs(lectura.total_pagos - lectura.suma_pagos) > 1:
        freno("La suma fila por fila no coincide con los totales de la planilla.", True)
    if not legibles:
        freno("La planilla llegó vacía.", True)
    if en_base and legibles < en_base * lim["minimo_filas"]:
        freno(f"La planilla trae {legibles} movimientos y el panel ya tiene {en_base}.")
    if len(plan.borrar) > lim["borrar"]:
        freno(f"Se borrarían {len(plan.borrar)} movimientos de una vez (el tope es {lim['borrar']}).")
    if len(plan.actualizar) > lim["corregir"]:
        freno(f"Se corregirían {len(plan.actualizar)} movimientos de una vez (el tope es {lim['corregir']}).")
    if len(plan.insertar) > lim["agregar"]:
        freno(f"Entrarían {len(plan.insertar)} movimientos de una vez (el tope es {lim['agregar']}).")
    if con_problema > lim["con_problema"]:
        freno(f"Hay {con_problema} filas que no se pueden leer.")
    return frenos


def bloquea(frenos, forzar=False):
    return any(f["grave"] or not forzar for f in frenos)


# ---------------------------------------------------------------- resumen y pedido a la base

def saldo_despues(movimientos, plan):
    total = sum((dinero(m.get("ingreso") or 0) - dinero(m.get("pago") or 0) for m in movimientos), CERO)
    total += sum((c["ingreso"] - c["pago"] for c in plan.insertar), CERO)
    total += sum((c["ingreso"] - c["pago"] - (c["antes"]["ingreso"] - c["antes"]["pago"]) for c in plan.actualizar), CERO)
    total -= sum((m["ingreso"] - m["pago"] for m in plan.borrar), CERO)
    return total


def huella(movimientos):
    """Foto de la tabla al momento de leerla: la base no aplica nada si cambió mientras tanto."""
    return {"n": len(movimientos),
            "ingreso": str(sum((dinero(m.get("ingreso") or 0) for m in movimientos), CERO)),
            "pago": str(sum((dinero(m.get("pago") or 0) for m in movimientos), CERO)),
            "max_id": max((m["id"] for m in movimientos), default=0)}


def avisos(plan):
    """Filas para revisar, para mostrar en Cuenta corriente (solo lo ven admin y dueño)."""
    def plata(m):
        return str(m["ingreso"] - m["pago"])

    salida = [{"tipo": "incompleta", "fila": f.fila, "fecha": f.fecha, "proveedor": f.proveedor, "detalle": f.detalle,
               "importe": str(f.ingreso - f.pago), "motivo": f.problema} for f in plan.incompletas]
    salida += [{"tipo": "retenida", "fecha": m["fecha"], "proveedor": m["proveedor"], "detalle": m["detalle"],
                "importe": plata(m), "motivo": motivo} for m, motivo in plan.retenidas]
    salida += [{"tipo": "distinta_panel", "fila": f.fila, "fecha": f.fecha, "proveedor": f.proveedor, "detalle": f.detalle,
                "importe": str(f.ingreso - f.pago),
                "motivo": f"está cargada a mano en el panel con otro importe ({plata(m)}); se cuenta la del panel"}
               for f, m in plan.ya_en_panel if abs((f.ingreso - f.pago) - (m["ingreso"] - m["pago"])) > 1]
    return salida


def pedido_aplicar(plan, movimientos):
    """JSON para la función cc_planilla_aplicar (los importes van como texto para no perder centavos)."""
    def limpiar(c):
        return {k: (str(v) if isinstance(v, Decimal) else v) for k, v in c.items() if k != "antes"}

    return {"huella": huella(movimientos), "proveedores": plan.proveedores_nuevos, "reactivar": plan.reactivar,
            "insertar": [limpiar(c) for c in plan.insertar], "actualizar": [limpiar(c) for c in plan.actualizar],
            "borrar": [m["id"] for m in plan.borrar]}
