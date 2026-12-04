"""Sync incremental de ventas de ML: ninguna orden puede quedar afuera.

Correr:  python3 -m reposicion.tests.test_ventas_sync
"""
from datetime import datetime, timedelta, timezone

from reposicion import core, db, ventas_sync

F = ventas_sync._ML_FECHA
INICIO = datetime(2026, 11, 29, tzinfo=timezone.utc)


def _api(ordenes):
    """Imita /orders/search: filtra por date_last_updated (bordes incluidos), pagina y ordena."""
    def get(url, token, params=None):
        d = datetime.strptime(params["order.date_last_updated.from"], F).replace(tzinfo=timezone.utc)
        h = datetime.strptime(params["order.date_last_updated.to"], F).replace(tzinfo=timezone.utc)
        dentro = [o for o in ordenes if d <= o["_u"] <= h]
        off, lim = params["offset"], params["limit"]
        assert off <= ventas_sync.ML_MAX_ORDENES_POR_VENTANA
        return {"paging": {"total": len(dentro)}, "results": dentro[off:off + lim]}
    return get


def _correr(ordenes, get=None):
    core.ml_ensure_token = lambda k, c: "t"
    core.ml_get = get or _api(ordenes)
    ventas_sync.time.sleep = lambda s: None
    return ventas_sync._ml_orders_updated_since(
        "ml_pret", {"user_id": 1, "label": "x"}, INICIO.strftime(F), (INICIO + timedelta(days=5)).strftime(F))


def test_mas_de_5000_ordenes_no_pierde_ninguna():
    ordenes = [{"id": i, "status": "cancelled" if i % 10 == 0 else "paid",
                "_u": INICIO + timedelta(seconds=i * 30)} for i in range(13000)]
    pagas, canceladas = _correr(ordenes)
    assert len(pagas) + len(canceladas) == 13000
    assert len(canceladas) == 1300


def test_si_la_api_no_responde_levanta_error():
    try:
        _correr([], get=lambda *a, **k: None)
    except RuntimeError:
        return
    raise AssertionError("tenía que fallar para que el cursor no avance")


def test_si_falla_no_se_mueve_el_cursor():
    guardado = []
    db.select = lambda *a, **k: [{"cursor_desde": "2026-12-02T07:00:00+00:00"}]
    db.upsert = lambda *a, **k: guardado.append(a)
    core.ml_ensure_token = lambda k, c: "t"
    core.ml_get = lambda *a, **k: None
    try:
        ventas_sync.sync_incremental({"channels": {"ml_pret": {"user_id": 1, "label": "x"}}}, "ml_pret")
    except RuntimeError:
        pass
    assert guardado == []


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
