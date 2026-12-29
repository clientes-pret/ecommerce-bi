#!/usr/bin/env python3
"""Completa precio y comisión en las ventas ya guardadas (para la rentabilidad por SKU) y recalcula la rentabilidad.
A mano, una sola vez: las ventas nuevas ya entran con precio por el sync diario.

    python3 -m reposicion.jobs.completar_precios --dias 120
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from reposicion import core, db, ventas_sync


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dias", type=int, default=120)
    ap.add_argument("--canal", choices=["todos", *ventas_sync.CANAL_TIPO], default="todos")
    a = ap.parse_args()
    config = db.load_config()
    fallas = []
    for canal in (ventas_sync.CANAL_TIPO if a.canal == "todos" else [a.canal]):
        try:
            ventas_sync.completar_precios(config, canal, dias=a.dias)
        except Exception as e:
            core.tnlog(f"✗ {canal}: {e}")
            fallas.append(canal)
    db.rpc(config, "repo_calcular_rentabilidad", timeout=120)
    core.tnlog("✓ Rentabilidad recalculada")
    if fallas:
        sys.exit(f"Sin terminar: {', '.join(fallas)}")


if __name__ == "__main__":
    main()
