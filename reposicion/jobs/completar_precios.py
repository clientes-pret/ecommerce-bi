#!/usr/bin/env python3
"""Completa precio, comisión y envío en las ventas ya guardadas (para la rentabilidad por SKU) y recalcula la rentabilidad.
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
    ap.add_argument("--solo-envios", action="store_true", help="no vuelve a leer las órdenes")
    a = ap.parse_args()
    config = db.load_config()
    fallas = []
    for canal in (ventas_sync.CANAL_TIPO if a.canal == "todos" else [a.canal]):
        try:
            if not a.solo_envios:
                ventas_sync.completar_precios(config, canal, dias=a.dias)
            if ventas_sync.CANAL_TIPO[canal] == "ml":
                ventas_sync.completar_envios(config, canal, dias=a.dias, maximo=100000)
                core.tnlog(f"✓ {canal}: envíos completados")
        except Exception as e:
            core.tnlog(f"✗ {canal}: {e}")
            fallas.append(canal)
    tn = [c for c, t in ventas_sync.CANAL_TIPO.items() if t == "tn" and a.canal in ("todos", c)]
    if tn:
        try:
            ventas_sync.completar_envios_tn(config, tn, dias=a.dias)
            core.tnlog("✓ Tiendanube: envíos completados")
        except Exception as e:
            core.tnlog(f"✗ envíos de Tiendanube: {e}")
            fallas.append("envíos de Tiendanube")
    db.rpc(config, "repo_calcular_rentabilidad", timeout=120)
    core.tnlog("✓ Rentabilidad recalculada")
    if fallas:
        sys.exit(f"Sin terminar: {', '.join(fallas)}")


if __name__ == "__main__":
    main()
