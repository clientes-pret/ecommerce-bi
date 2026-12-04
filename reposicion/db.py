#!/usr/bin/env python3
"""
reposicion/db.py — helpers finos sobre la REST de Supabase (PostgREST).

Mismo patrón que semaforo_ml.py:subir_a_supabase() (headers con
service_role_key, POST directo con `requests`) — sin librerías nuevas.

Config: variable de entorno CONFIG_JSON (JSON completo, usado por los jobs
en GitHub Actions) o, si no existe, config.json local (uso manual/testing).
"""

import json
import os
from pathlib import Path

import requests

ROOT = Path(__file__).parent.parent


# Claves que se pueden cambiar sin rehacer el secret CONFIG_JSON entero (que no se puede leer de vuelta):
# si la variable de entorno existe y no está vacía, pisa ese campo. Rotación de credenciales del 20/11/2026.
_OVERRIDES = {
    "ML_PRET_CLIENT_SECRET": ("ml_pret", "client_secret"),
    "TN_PRET_TOKEN": ("tn_pret", "access_token"),
    "TN_LAVAN_TOKEN": ("tn_lavan", "access_token"),
}


def load_config():
    raw = os.environ.get("CONFIG_JSON")
    if raw:
        config = json.loads(raw)
    else:
        with open(ROOT / "config.json") as f:
            config = json.load(f)
    for var, (canal, campo) in _OVERRIDES.items():
        valor = os.environ.get(var, "").strip()
        if valor and canal in config.get("channels", {}):
            config["channels"][canal][campo] = valor
    return config


def _sb(config):
    sb = config.get("supabase")
    if not sb or not sb.get("url") or not sb.get("service_role_key"):
        raise RuntimeError("Falta config['supabase'] (url + service_role_key)")
    return sb


def _headers(config, prefer=None):
    sb = _sb(config)
    headers = {
        "apikey": sb["service_role_key"],
        "Authorization": f"Bearer {sb['service_role_key']}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers


def _url(config, table):
    return f"{_sb(config)['url']}/rest/v1/{table}"


def select(config, table, params=None, page_size=1000):
    """GET con filtros PostgREST (ej: {'sku': 'eq.ABC123', 'select': 'sku,nombre'}),
    paginado con Range hasta traer todas las filas — PostgREST devuelve como
    máximo 1000 filas por default si no se pagina explícitamente, y varias
    tablas de esta app (repo_ventas_items, repo_stock_snapshot acumulado) ya
    superan eso."""
    all_rows = []
    offset = 0
    headers = _headers(config)
    while True:
        headers["Range"] = f"{offset}-{offset + page_size - 1}"
        r = requests.get(_url(config, table), headers=headers, params=params or {}, timeout=30)
        if r.status_code not in (200, 206):
            r.raise_for_status()
        batch = r.json()
        all_rows.extend(batch)
        if len(batch) < page_size:
            break
        offset += page_size
    return all_rows


def select_una(config, table, params):
    """La primera fila que cumple los filtros (o None), sin paginar el resto."""
    headers = _headers(config)
    r = requests.get(_url(config, table), headers=headers, params={**params, "limit": 1}, timeout=30)
    r.raise_for_status()
    filas = r.json()
    return filas[0] if filas else None


def insert(config, table, rows, ignore_duplicates=False, chunk=500):
    """POST en lotes de `chunk`. `ignore_duplicates=True` => no falla si viola
    un unique constraint (usado para upserts "bare" o inserts idempotentes,
    ej. detección de quiebre con el índice único parcial)."""
    if not rows:
        return
    prefer = "resolution=ignore-duplicates,return=minimal" if ignore_duplicates else "return=minimal"
    for i in range(0, len(rows), chunk):
        lote = rows[i:i + chunk]
        r = requests.post(_url(config, table), headers=_headers(config, prefer), json=lote, timeout=30)
        if r.status_code not in (200, 201, 409):
            raise RuntimeError(f"Insert falló en {table}: {r.status_code} {r.text[:300]}")


def upsert(config, table, rows, on_conflict, chunk=500):
    """POST con Prefer: resolution=merge-duplicates — upsert real (pisa las
    columnas enviadas si ya existe la fila, según `on_conflict`)."""
    if not rows:
        return
    headers = _headers(config, prefer="resolution=merge-duplicates,return=minimal")
    for i in range(0, len(rows), chunk):
        lote = rows[i:i + chunk]
        r = requests.post(
            _url(config, table), headers=headers, json=lote,
            params={"on_conflict": on_conflict}, timeout=30,
        )
        if r.status_code not in (200, 201):
            raise RuntimeError(f"Upsert falló en {table}: {r.status_code} {r.text[:300]}")


def rpc(config, funcion, args=None, timeout=60):
    """POST a una función de la base (con la clave de servicio). Devuelve su resultado."""
    r = requests.post(_url(config, f"rpc/{funcion}"), headers=_headers(config), json=args or {}, timeout=timeout)
    if r.status_code not in (200, 204):
        raise RuntimeError(f"Función {funcion} falló: {r.status_code} {r.text[:300]}")
    return None if r.status_code == 204 else r.json()


def patch(config, table, params, body):
    """PATCH con filtros PostgREST (ej: {'id': 'eq.42'})."""
    r = requests.patch(_url(config, table), headers=_headers(config, prefer="return=minimal"),
                        params=params, json=body, timeout=30)
    if r.status_code not in (200, 204):
        raise RuntimeError(f"Patch falló en {table}: {r.status_code} {r.text[:300]}")


def delete(config, table, params):
    """DELETE con filtros PostgREST (ej: {'cuenta': 'eq.mp_pret'}). Sin filtros no borra nada."""
    if not params:
        raise ValueError("delete sin filtros")
    r = requests.delete(_url(config, table), headers=_headers(config, prefer="return=minimal"),
                        params=params, timeout=30)
    if r.status_code not in (200, 204):
        raise RuntimeError(f"Delete falló en {table}: {r.status_code} {r.text[:300]}")
