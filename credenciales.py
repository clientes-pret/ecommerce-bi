"""Credenciales para los scripts sueltos: se leen de config.json (no se sube a GitHub).
Nunca escribir tokens ni claves dentro del código: este repositorio es público."""
import json
import os
from pathlib import Path


def canal(nombre):
    with open(Path(__file__).resolve().parent / "config.json", encoding="utf-8") as f:
        return json.load(f)["channels"][nombre]


def tn_token(marca):
    """Token de Tiendanube de 'pret' o 'lavan'."""
    return canal(f"tn_{marca}")["access_token"]


def ml_secret(marca):
    """Clave secreta de la aplicación de Mercado Libre de 'pret' o 'lavan'."""
    return canal(f"ml_{marca}")["client_secret"]


def ml_permiso(marca, tipo="refresh"):
    """Permiso de Mercado Libre ('refresh' o 'access') de 'pret' o 'lavan', para los scripts sueltos.
    Se toma de la variable de entorno ML_<MARCA>_<TIPO>_TOKEN y si no está queda vacío. No se lee de config.json
    a propósito: el permiso de renovación sirve una sola vez, y gastarlo desde un script puede cortar los procesos
    automáticos."""
    return os.environ.get(f"ML_{marca.upper()}_{tipo.upper()}_TOKEN", "")
