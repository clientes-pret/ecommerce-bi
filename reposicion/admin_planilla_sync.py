#!/usr/bin/env python3
"""
reposicion/admin_planilla_sync.py — trae la planilla de administración (Google Sheets: Hoja1 = a pagar, FINALIZADO =
pagado) a la Agenda de pagos (cf_compromisos), que usa el Cashflow. Solo LEE la planilla. Reglas en
admin_planilla_core.py.

Por defecto simula: no escribe nada.

    python3 -m reposicion.admin_planilla_sync                       # simula
    python3 -m reposicion.admin_planilla_sync --detalle             # simula y lista cada cambio (solo en la compu)
    python3 -m reposicion.admin_planilla_sync --aplicar             # guarda en la base
    python3 -m reposicion.admin_planilla_sync --prueba              # no toca la Agenda; deja el resumen en la base
    python3 -m reposicion.admin_planilla_sync --aplicar --forzar    # pasa los topes de cantidad
    python3 -m reposicion.admin_planilla_sync --archivo hojas.json  # lee {"hoja1": [...], "finalizado": [...]}

Variables de entorno:
    ADMIN_PLANILLA_ID        id de la planilla (no se escribe en el repo, que es público)
    GOOGLE_SA_PLANILLA_JSON  JSON de la cuenta de servicio con la que se compartió la planilla (solo lector)

El registro de GitHub Actions es público: ahí no se imprimen nombres ni importes.
"""

import argparse
import datetime as dt
import json
import os
import sys
from decimal import Decimal

from reposicion import admin_planilla_core as core
from reposicion import db

RANGOS = {"hoja1": "Hoja1!A1:H", "finalizado": "FINALIZADO!A1:I"}
EN_ACTIONS = bool(os.environ.get("GITHUB_ACTIONS"))


def hoy_ar():
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=3)).date()


def leer_google():
    sheet_id = os.environ.get("ADMIN_PLANILLA_ID", "").strip()
    cuenta = os.environ.get("GOOGLE_SA_PLANILLA_JSON", "").strip()
    if not sheet_id or not cuenta:
        raise RuntimeError("Faltan ADMIN_PLANILLA_ID o GOOGLE_SA_PLANILLA_JSON")
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_info(
        json.loads(cuenta), scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])
    s = AuthorizedSession(creds)
    out = {}
    for k, rango in RANGOS.items():
        r = s.get(f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}/values/{rango}",
                  params={"valueRenderOption": "UNFORMATTED_VALUE", "dateTimeRenderOption": "SERIAL_NUMBER"},
                  timeout=60)
        if r.status_code != 200:
            raise RuntimeError(f"Google respondió {r.status_code} al leer la planilla")
        out[k] = r.json().get("values", [])
    return out


def leer_base(config):
    agenda = db.select(config, "cf_compromisos", {
        "select": "id,fecha,beneficiario,imputacion,medio,banco,monto,estado,estado_fecha,nota,origen,clave_origen,"
                  "recurrente_id,proveedor_id", "order": "id"})
    agenda = [a for a in agenda if a["estado"] != "anulado" or a["origen"] == "admin"]
    for a in agenda:
        a["fecha"] = dt.date.fromisoformat(a["fecha"])
        a["monto"] = Decimal(str(a["monto"]))
    reglas = db.select(config, "cc_costos_recurrentes", {"select": "id,concepto,desde,hasta", "order": "id"})
    proveedores = db.select(config, "cc_proveedores", {"select": "id,nombre", "order": "id"})
    return agenda, reglas, proveedores


def pesos(x):
    return f"${float(x):,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def imprimir(plan, detalle):
    r = core.resumen(plan)
    print(" · ".join(f"{k} {v}" for k, v in r.items()))
    print("Excluidas:", ", ".join(f"{k}: {v}" for k, v in plan["excluidas"].items()) or "ninguna")
    for f in plan["frenos"]:
        print("FRENO:", f["texto"])
    if not detalle:
        return

    def fil(f):
        rec = " · reemplaza costo" if f.get("recurrente_id") else ""
        fecha = f["fecha"] if f.get("tiene_fecha", True) else "SIN FECHA"
        return f"{fecha} · {f['beneficiario']} · {f['imputacion']} · {pesos(f['monto'])} · {f['estado']}{rec}"

    for titulo, lineas in (
        ("Nuevas", [fil(f) for f in plan["insertar"]]),
        ("Ya estaban en la Agenda", [f"[{c['como']}] {fil(c['antes'])}\n      → {fil(c['nueva'])}" for c in plan["reconocer"]]),
        ("Corregidas", [f"{fil(c['antes'])}\n      → {fil(c['nueva'])} ({', '.join(c['campos'])})" for c in plan["actualizar"]]),
        ("Anuladas", [fil(a) for a in plan["anular"]]),
        ("En la Agenda pero no en la planilla (quedan como están)", [fil(a) for a in plan["sin_reconocer"]]),
    ):
        if lineas:
            print(f"\n== {titulo} ({len(lineas)})")
            for linea in lineas:
                print("  ", linea)


def detalle_json(plan):
    def fil(f):
        return {"fecha": f["fecha"].isoformat() if f.get("tiene_fecha", True) else None,
                "beneficiario": f["beneficiario"], "imputacion": f["imputacion"], "monto": str(f["monto"]),
                "estado": f["estado"], "recurrente_id": f.get("recurrente_id")}
    return {
        "nuevas": [fil(f) for f in plan["insertar"]],
        "reconocidas": [{"como": c["como"], "antes": fil(c["antes"]), "nueva": fil(c["nueva"])} for c in plan["reconocer"]],
        "corregidas": [{"antes": fil(c["antes"]), "nueva": fil(c["nueva"]), "campos": c["campos"]} for c in plan["actualizar"]],
        "anuladas": [fil(a) for a in plan["anular"]],
        "sin_reconocer": [fil(a) for a in plan["sin_reconocer"]],
        "excluidas": plan["excluidas"],
    }


def registrar(config, estado, mensaje, plan=None, detalle=False):
    fila = {"estado": estado, "mensaje": mensaje}
    if plan is not None:
        fila.update(core.resumen(plan), avisos=core.avisos(plan))
        fila.pop("iguales", None)
        if detalle:
            fila["detalle"] = detalle_json(plan)
    db.insert(config, "cf_admin_corridas", [fila])


def sincronizar(config, hojas, aplicar, forzar, detalle, prueba=False):
    """Devuelve 'simulacion', 'prueba', 'ok', 'sin_cambios' o 'frenada'."""
    hoja1, problemas1 = core.leer_pestania(hojas["hoja1"])
    finalizado, problemas2 = core.leer_pestania(hojas["finalizado"])
    agenda, reglas, proveedores = leer_base(config)
    hoy = hoy_ar()
    plan = core.calcular(hoja1, finalizado, agenda, reglas, proveedores, hoy)
    if not EN_ACTIONS:
        imprimir(plan, detalle)
        if problemas1:
            print(f"Filas ilegibles en Hoja1: {[p['fila'] for p in problemas1]}")
    frenada = bool(plan["frenos"]) and not forzar
    if prueba:
        registrar(config, "prueba", " ".join(f["texto"] for f in plan["frenos"]) or None, plan, detalle=True)
        return "frenada" if frenada else "prueba"
    if not aplicar:
        return "frenada" if frenada else "simulacion"
    if frenada:
        registrar(config, "frenada", " ".join(f["texto"] for f in plan["frenos"]), plan)
        return "frenada"
    r = core.resumen(plan)
    if not (r["nuevas"] or r["reconocidas"] or r["corregidas"] or r["anuladas"]):
        registrar(config, "sin_cambios", None, plan)
        if aplicar:  # un mes nuevo de un costo que se repite puede haberse cargado después de la última corrida
            db.rpc(config, "cf_admin_costos_reales", {}, timeout=60)
        return "sin_cambios"
    pedido = core.pedido_aplicar(plan, hoy)
    pedido["corrida"] = {k: v for k, v in r.items() if k != "iguales"}
    pedido["corrida"]["avisos"] = core.avisos(plan)
    db.rpc(config, "cf_admin_aplicar", {"p": pedido}, timeout=120)  # todo junto o nada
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
    hojas = None
    try:
        if a.archivo:
            with open(a.archivo) as f:
                hojas = json.load(f)
        else:
            hojas = leer_google()
        estado = sincronizar(config, hojas, a.aplicar, a.forzar, a.detalle, a.prueba)
    except Exception as e:
        if a.aplicar or a.prueba:
            try:
                registrar(config, "error", f"No se pudo actualizar ({type(e).__name__}: {str(e)[:200]})")
            except Exception:
                pass
        if EN_ACTIONS:
            if hojas is None:
                sys.exit(f"No se pudo leer la planilla ({type(e).__name__}: {str(e)[:200]})")
            sys.exit(f"Error al sincronizar ({type(e).__name__}). El detalle quedó en la base.")
        raise
    print(f"Resultado: {estado}")
    if estado == "frenada":
        sys.exit(1)


if __name__ == "__main__":
    main()
