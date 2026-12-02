#!/usr/bin/env python3
"""
reposicion/mkt_reposicion.py — reposición con foco en la web (Tienda Nube Pret a Home) → tabla mkt_reposicion.

La reposición general (weekly_calc.py) suma las ventas de todos los canales, y Mercado Libre se lleva casi todo el
peso: un producto que se vende bien en la web pero poco en ML aparece como "OK" y se quiebra. Acá se calcula lo mismo,
pero con las ventas de Tienda Nube Pret SOLAMENTE (repo_ventas_items, canal tn_pret). Las fórmulas son las de core.py
(velocidad = promedio sobre días con stock + 25 % del exceso del ritmo de 7 días; unidades a pedir = velocidad ×
cobertura − stock): lo único que cambia es qué ventas entran. Nada de core.py se reescribe.

  • Stock = depósito (el que ve la web), leído de mkt_producto (se refresca cada 3 h con mkt_sync).
  • Cobertura objetivo = repo_settings.coverage_days, la misma que la reposición general.
  • Un SKU repetido en dos productos de la tienda cuenta una vez (mismo stock en todos lados: regla del usuario).
  • Solo se guardan los SKU con ventas web en la ventana de 60 días y no descontinuados.
  • Para comparar, se guarda al lado lo que dice la reposición general (todos los canales) de ese SKU.

Uso:  python3 -m reposicion.mkt_reposicion            (simula, no guarda)
      python3 -m reposicion.mkt_reposicion --aplicar  (guarda en mkt_reposicion)
"""

import argparse
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from reposicion import core, db
from reposicion.jobs import weekly_calc

DIAS = 60            # ventana de ventas (igual que la reposición general)
UMBRAL_CRITICO = 14  # días de cobertura: igual que core.build_rows
UMBRAL_BAJO = 30


def alerta_web(stock, ventas_60, dias_quiebre):
    """Mismos umbrales que core.build_rows. Un producto agotado con ventas en la ventana es SIN STOCK sin importar cuánto
    vende (corrección del 19/10/2026: con el piso de 1 unidad por semana de core, uno que vende poco caía en CRÍTICO)."""
    if ventas_60 <= 0:
        return "sin_ventas"
    if stock <= 0:
        return "sin_stock"
    if dias_quiebre < UMBRAL_CRITICO:
        return "critico"
    if dias_quiebre < UMBRAL_BAJO:
        return "bajo"
    return "ok"


def calcular_sku(sku, u60, u7, stock, cobertura):
    """Velocidad, días a quiebre, alerta y unidades a reponer de UN SKU con las ventas que se le pasen. Usa las funciones
    de core.py tal cual (core.set_stock_days tiene que estar cargado antes). `u60`/`u7` = unidades en 60 y 7 días."""
    base = core.DAYS
    dias_prom = core.dias_para_promedio(sku, "deposito", base, u60)
    vel_prom = u60 / dias_prom if dias_prom > 0 else 0
    vel_rec = core.vel_reciente(u7, sku, "deposito", base)
    vel = round(core.combinar_velocidad(vel_prom, vel_rec), 4)
    dias_quiebre = int(stock / vel) if vel > 0 else None
    return {
        "vel_diaria": vel, "vel_semanal": round(vel * 7, 2),
        "dias_quiebre": dias_quiebre,
        "alerta": alerta_web(stock, u60, dias_quiebre if dias_quiebre is not None else 9999),
        "a_reponer": core.units_to_order(stock, vel, cobertura) if vel > 0 else 0,
    }


def stock_por_sku(productos):
    """{sku: (stock, product_id, producto, variante, categoria, marca, imagen, handle)} de los productos publicados.
    Un SKU en más de un producto: el stock es único (el mayor), y el producto que se muestra es el publicado más nuevo."""
    por_sku = {}
    for p in sorted(productos, key=lambda x: x["product_id"]):
        if not p.get("publicado", True):
            continue
        for v in p.get("variantes") or []:
            sku = str(v.get("sku") or "").strip()
            if not sku:
                continue
            ant = por_sku.get(sku)
            stock = max(v.get("stock") or 0, ant[0] if ant else 0)
            por_sku[sku] = (stock, p["product_id"], p.get("nombre"), v.get("nombre") or "", p.get("categoria"), p.get("marca"),
                            p.get("imagen"), p.get("handle"))
    return por_sku


def sumar_ventas(filas, hoy):
    """{sku: [u60, u30, u7]} desde líneas de repo_ventas_items (ya filtradas por canal y estado)."""
    out = defaultdict(lambda: [0, 0, 0])
    c30, c7 = hoy - timedelta(days=30), hoy - timedelta(days=core.RECENT_DAYS)
    for r in filas:
        sku = str(r.get("sku") or "").strip()
        if not sku:
            continue
        n = r["cantidad"]
        out[sku][0] += n
        try:
            creada = datetime.fromisoformat(str(r["creado_at"]).replace("Z", "+00:00"))
        except Exception:
            continue
        if creada >= c30:
            out[sku][1] += n
        if creada >= c7:
            out[sku][2] += n
    return out


def construir(config, hoy=None):
    hoy = hoy or core.NOW
    cobertura = weekly_calc.get_coverage_days(config)
    core.configure(days=DIAS, coverage_days=cobertura)
    core.set_stock_days(weekly_calc.cargar_dias_con_stock(config))

    productos = db.select(config, "mkt_producto", {"select": "product_id,nombre,categoria,marca,imagen,handle,publicado,variantes",
                                                   "order": "product_id"})
    catalogo = stock_por_sku(productos)
    ventas = sumar_ventas(weekly_calc._ventas_rows(config, "tn_pret", core.DATE_FROM_STR), hoy)
    core.tnlog(f"  {len(catalogo)} SKU en la tienda, {len(ventas)} con ventas web en {DIAS} días")

    repo = {r["sku"]: r for r in db.select(config, "repo_productos", {"select": "sku,descontinuado,fuera_de_temporada", "order": "sku"})}
    general = {r["sku"]: r for r in db.select(config, "repo_calculo_semanal", {
        "select": "sku,vel_diaria_deposito,a_reponer_deposito,dias_quiebre_deposito,alerta_deposito",
        "semana_iso": f"eq.{weekly_calc.semana_iso()}", "order": "sku"})}

    filas = []
    for sku, (u60, u30, u7) in ventas.items():
        if sku not in catalogo or repo.get(sku, {}).get("descontinuado"):
            continue
        stock, pid, nombre, variante, cat, marca, imagen, handle = catalogo[sku]
        c = calcular_sku(sku, u60, u7, stock, cobertura)
        g = general.get(sku, {})
        filas.append({
            "sku": sku, "product_id": pid, "producto": nombre, "variante": variante, "categoria": cat, "marca": marca,
            "imagen": imagen, "handle": handle, "stock": stock, "u60": u60, "u30": u30, "u7": u7,
            "vel_diaria": c["vel_diaria"], "vel_semanal": c["vel_semanal"], "dias_quiebre": c["dias_quiebre"],
            "fecha_quiebre": (hoy + timedelta(days=c["dias_quiebre"])).date().isoformat() if c["dias_quiebre"] is not None and c["dias_quiebre"] < 3650 else None,
            "alerta": c["alerta"], "a_reponer": c["a_reponer"], "cobertura_dias": cobertura,
            "fuera_de_temporada": bool(repo.get(sku, {}).get("fuera_de_temporada")),
            "gen_vel_diaria": g.get("vel_diaria_deposito"), "gen_a_reponer": g.get("a_reponer_deposito"),
            "gen_dias_quiebre": g.get("dias_quiebre_deposito"), "gen_alerta": g.get("alerta_deposito"),
            "actualizado_at": datetime.now(timezone.utc).isoformat(),
        })

    # Desde cuándo está agotado (primer día de la racha de ceros en los snapshots); None = ya estaba en 0 al empezar el historial.
    agotados = {f["sku"] for f in filas if f["stock"] <= 0}
    inicios = weekly_calc._inicio_racha_cero(config, agotados, "stock_deposito") if agotados else {}
    for f in filas:
        f["agotado_desde"] = inicios.get(f["sku"])
    return filas


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--aplicar", action="store_true", help="guardar en Supabase (sin esto solo muestra)")
    args = ap.parse_args()
    config = db.load_config()
    filas = construir(config)
    cuenta = defaultdict(int)
    for f in filas:
        cuenta[f["alerta"]] += 1
    core.tnlog(f"  por alerta: {dict(cuenta)} · a reponer (web): {sum(f['a_reponer'] for f in filas)} u.")
    if not args.aplicar:
        peor = sorted((f for f in filas if f["alerta"] in ("sin_stock", "critico")), key=lambda f: -f["u30"])[:8]
        for f in peor:
            core.tnlog(f"  {f['alerta']:<9} {f['sku']:<28} 30d web {f['u30']:>4} · stock {f['stock']:>4} · a reponer {f['a_reponer']:>4} "
                       f"(general: {f['gen_a_reponer']}, {f['gen_alerta']})")
        core.tnlog(f"(simulación) guardaría {len(filas)} SKU")
        return
    db.upsert(config, "mkt_reposicion", filas, on_conflict="sku")
    # Lo que ya no vende en la web (o salió de la tienda) deja de figurar: se borra lo que esta corrida no tocó.
    db.delete(config, "mkt_reposicion", {"actualizado_at": "lt." + (datetime.now(timezone.utc) - timedelta(minutes=30)).isoformat()})
    core.tnlog(f"✓ guardado: {len(filas)} SKU en mkt_reposicion")


if __name__ == "__main__":
    main()
