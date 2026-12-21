#!/usr/bin/env python3
"""
reposicion/jobs/full_stock.py — cada hora: stock Full de Mercado Libre a repo_full_vivo.

Solo LEE de Mercado Libre. No toca la foto diaria (repo_stock_snapshot) ni el
cálculo. Pregunta solo el stock de los depósitos Full que vio la última lectura
completa del catálogo (repo_full_pools): la API del tablero usa este número cuando es más nuevo que ambos.

Uso local: python3 -m reposicion.jobs.full_stock
"""

import sys
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from reposicion import core, db
from reposicion.jobs.daily_stock import fetch_full, fetch_full_liviano, previous_snapshot_by_sku

# Si ML devuelve de golpe muchos menos SKUs con stock Full que la última foto, la
# lectura vino incompleta: es preferible dejar el dato anterior a marcar todo en 0.
MINIMO_VS_ANTERIOR = 0.7


def filas_a_guardar(full, anteriores, ahora):
    """Una fila por SKU con stock Full hoy, más los que tenían y ya no aparecen (quedan en 0:
    ML pausa las publicaciones agotadas y dejan de venir en el listado de activas)."""
    return [{"sku": s, "full_pret": full.get(s, {}).get("full_pret", 0),
             "full_lavan": full.get(s, {}).get("full_lavan", 0), "actualizado_at": ahora}
            for s in sorted(set(full) | set(anteriores))]


def lectura_completa(full, anterior_con_stock):
    con_stock = sum(1 for v in full.values() if v["full_pret"] > 0)
    return con_stock >= anterior_con_stock * MINIMO_VS_ANTERIOR


def main():
    config = db.load_config()
    ahora = datetime.now(timezone.utc).isoformat()
    # --catalogo relee todas las publicaciones y rehace la lista de depósitos Full (lo hace el job diario).
    full = fetch_full(config)[0] if "--catalogo" in sys.argv else fetch_full_liviano(config)

    foto = previous_snapshot_by_sku(config, "9999-12-31")  # la foto más nueva, incluida la de hoy
    previas = db.select(config, "repo_full_vivo", params={"select": "sku,full_pret,full_lavan", "order": "sku.asc"})
    anteriores = ({s for s, r in foto.items() if (r["stock_full_pret"] or 0) + (r["stock_full_lavan"] or 0) > 0}
                  | {r["sku"] for r in previas})
    referencia = sum(1 for r in foto.values() if (r["stock_full_pret"] or 0) > 0)
    if not lectura_completa(full, referencia):
        raise RuntimeError("Mercado Libre devolvió muchos menos SKUs con stock Full que la última foto: no se guarda")

    filas = filas_a_guardar(full, anteriores, ahora)
    db.upsert(config, "repo_full_vivo", filas, on_conflict="sku")
    core.tnlog(f"✓ Full al instante: {len(filas)} SKUs guardados")


if __name__ == "__main__":
    main()
