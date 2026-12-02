"""Credenciales para los scripts sueltos: se leen de config.json (no se sube a GitHub).
Nunca escribir tokens ni claves dentro del código: este repositorio es público."""
import json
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
