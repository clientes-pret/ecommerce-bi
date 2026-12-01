#!/usr/bin/env python3
"""
reposicion/cc_planilla_sync.py — trae la planilla de cuenta corriente de proveedores (Google Sheets) al Panel de
control (cc_movimientos). Solo LEE la planilla. Las reglas están en cc_planilla_core.py.

Por defecto simula: no escribe nada.

    python3 -m reposicion.cc_planilla_sync                      # simula
    python3 -m reposicion.cc_planilla_sync --detalle            # simula y lista cada cambio (solo en la compu)
    python3 -m reposicion.cc_planilla_sync --aplicar            # guarda en la base
    python3 -m reposicion.cc_planilla_sync --prueba             # no toca movimientos; deja el resumen en la base
    python3 -m reposicion.cc_planilla_sync --aplicar --forzar   # pasa los topes de cantidad (nunca los de totales)
    python3 -m reposicion.cc_planilla_sync --archivo hoja.json  # lee un volcado {"values": [...]} en vez de Google

Variables de entorno:
    CC_PLANILLA_ID           id de la planilla (no se escribe en el repo, que es público)
    GOOGLE_SA_PLANILLA_JSON  JSON de la cuenta de servicio de Google con la que se compartió la planilla (solo lector)

El registro de GitHub Actions es público: ahí no se imprimen nombres, importes ni cantidades.
"""

import argparse
import datetime as dt
import json
import os
import sys

from reposicion import cc_planilla_core as core
from reposicion import db

RANGO = "Hoja1!A1:J"
EN_ACTIONS = bool(os.environ.get("GITHUB_ACTIONS"))


def hoy_ar():
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=3)).date()


def leer_google():
    sheet_id = os.environ.get("CC_PLANILLA_ID", "").strip()
    cuenta = os.environ.get("GOOGLE_SA_PLANILLA_JSON", "").strip()
    if not sheet_id or not cuenta:
        raise RuntimeError("Faltan CC_PLANILLA_ID o GOOGLE_SA_PLANILLA_JSON")
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_info(
        json.loads(cuenta), scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])
    r = AuthorizedSession(creds).get(
        f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}/values/{RANGO}",
        params={"valueRenderOption": "UNFORMATTED_VALUE", "dateTimeRenderOption": "SERIAL_NUMBER"}, timeout=60)
    if r.status_code != 200:
        raise RuntimeError(f"Google respondió {r.status_code} al leer la planilla")
    return r.json().get("values", [])


def leer_base(config, simulando=False):
    proveedores = db.select(config, "cc_proveedores", {"select": "id,nombre,activo", "order": "id"})
    nombres = {p["id"]: p["nombre"] for p in proveedores}
    movimientos = db.select(config, "cc_movimientos", {
        "select": "id,proveedor_id,fecha,tipo,detalle,numero,ingreso,pago,origen,orden_original,"
                  "oc_id,recepcion_id,control_estado,cheque_cobrado", "order": "id"})
    for m in movimientos:
        m["proveedor"] = nombres[m["proveedor_id"]]
    try:
        alias = {a["nombre_planilla"]: a["proveedor"]
                 for a in db.select(config, "cc_planilla_alias", {"select": "*", "order": "nombre_planilla"})}
    except Exception:
        if not simulando:  # al guardar, sin la lista de nombres equivalentes no se sigue
            raise
        alias = {}  # la tabla todavía no existe (simulación antes de crearla)
    return movimientos, proveedores, alias


def pesos(x):
    return f"${x:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def imprimir(plan, lectura, movimientos, detalle):
    print(f"Planilla: {len(lectura.filas)} filas · saldo {pesos(lectura.suma_ingresos - lectura.suma_pagos)}")
    antes = sum((core.dinero(m["ingreso"]) - core.dinero(m["pago"]) for m in movimientos), core.CERO)
    print(f"Panel: saldo hoy {pesos(antes)} → después {pesos(core.saldo_despues(movimientos, plan))}")
    print(f"Sin cambios {plan.iguales} · nuevas {len(plan.insertar)} · corregidas {len(plan.actualizar)} · "
          f"borradas {len(plan.borrar)}")
    print(f"Ya cargadas a mano en el panel {len(plan.ya_en_panel)} · conservadas para revisar {len(plan.retenidas)} · "
          f"filas incompletas {len(plan.incompletas)} · proveedores nuevos {len(plan.proveedores_nuevos)}")
    for f in plan.frenos:
        print("FRENO:", f["texto"])
    if not detalle:
        return

    def mov(m):
        return f"{m['fecha']} · {m['proveedor']} · {m['detalle']} · factura {pesos(m['ingreso'])} · pago {pesos(m['pago'])}"

    for titulo, lineas in (
        ("Proveedores nuevos", [p["nombre"] for p in plan.proveedores_nuevos]),
        ("Nuevas", [mov(c) for c in plan.insertar]),
        ("Corregidas", [f"{mov(c['antes'])}\n      → {mov(c)}" for c in plan.actualizar]),
        ("Borradas", [mov(m) for m in plan.borrar]),
        ("Para revisar", [f"{a['motivo']}: {a['fecha']} · {a['proveedor']} · {a['detalle']} · {a['importe']}"
                          for a in core.avisos(plan)]),
    ):
        if lineas:
            print(f"\n== {titulo} ({len(lineas)})")
            for linea in lineas:
                print("  ", linea)


def registrar(config, estado, mensaje, lectura=None, plan=None):
    fila = {"estado": estado, "mensaje": mensaje}
    if lectura is not None:
        fila["saldo_planilla"] = str(lectura.suma_ingresos - lectura.suma_pagos)
    if plan is not None:
        fila.update(avisos=core.avisos(plan), nuevas=len(plan.insertar), corregidas=len(plan.actualizar),
                    borradas=len(plan.borrar))
    db.insert(config, "cc_planilla_corridas", [fila])


def sincronizar(config, values, aplicar, forzar, detalle, prueba=False):
    """Devuelve 'simulacion', 'prueba', 'ok', 'sin_cambios' o 'frenada'."""
    lectura = core.leer_planilla(values, hoy_ar())
    movimientos, proveedores, alias = leer_base(config, simulando=not (aplicar or prueba))
    plan = core.calcular(lectura, movimientos, proveedores, alias)
    if not EN_ACTIONS:
        imprimir(plan, lectura, movimientos, detalle)
    frenada = core.bloquea(plan.frenos, forzar)
    if prueba:
        motivos = " ".join(f["texto"] for f in plan.frenos) or None
        registrar(config, "prueba", motivos, lectura, plan)
        return "frenada" if frenada else "prueba"
    if not aplicar:
        return "frenada" if frenada else "simulacion"
    if frenada:
        registrar(config, "frenada", " ".join(f["texto"] for f in plan.frenos), lectura, plan)
        return "frenada"
    if not (plan.hay_cambios or plan.proveedores_nuevos):
        registrar(config, "sin_cambios", None, lectura, plan)
        return "sin_cambios"
    # La base aplica todo junto o nada, guarda la versión anterior de cada fila y registra la corrida.
    pedido = core.pedido_aplicar(plan, movimientos)
    pedido["saldo_planilla"] = str(lectura.suma_ingresos - lectura.suma_pagos)
    pedido["avisos"] = core.avisos(plan)
    db.rpc(config, "cc_planilla_aplicar", {"p": pedido}, timeout=120)
    return "ok"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--aplicar", action="store_true")
    ap.add_argument("--prueba", action="store_true")
    ap.add_argument("--forzar", action="store_true")
    ap.add_argument("--detalle", action="store_true")
    ap.add_argument("--archivo")
    a = ap.parse_args()
    if a.detalle and EN_ACTIONS:
        sys.exit("--detalle no se usa en GitHub Actions: el registro es público")
    if a.aplicar and a.prueba:
        sys.exit("--prueba y --aplicar no van juntos")
    if a.archivo and (a.aplicar or a.prueba):
        sys.exit("--archivo es solo para simular: para guardar se lee la planilla en vivo")
    config = db.load_config()
    values = None
    try:
        if a.archivo:
            with open(a.archivo) as f:
                values = json.load(f)["values"]
        else:
            values = leer_google()
        estado = sincronizar(config, values, a.aplicar, a.forzar, a.detalle, a.prueba)
    except Exception as e:
        if a.aplicar or a.prueba:
            try:
                registrar(config, "error", f"No se pudo actualizar ({type(e).__name__}: {str(e)[:200]})")
            except Exception:
                pass
        if EN_ACTIONS:
            if values is None:  # falló la lectura en Google: el mensaje no trae datos de las filas
                sys.exit(f"No se pudo leer la planilla ({type(e).__name__}: {str(e)[:200]})")
            # a partir de acá el mensaje puede traer datos de las filas
            sys.exit(f"Error al sincronizar ({type(e).__name__}). El detalle quedó en la base.")
        raise
    print(f"Resultado: {estado}")
    if estado == "frenada":
        sys.exit(1)  # que GitHub lo marque como fallado


if __name__ == "__main__":
    main()
