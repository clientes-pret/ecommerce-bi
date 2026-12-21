"""Lecturas de Mercado Libre completas o nada.  Correr:  python3 -m reposicion.tests.test_lectura_ml"""
import requests

from reposicion import core
from reposicion.jobs import daily_stock, weekly_calc

core.time.sleep = lambda s: PAUSAS.append(s)
core.tnlog = lambda m: None
PAUSAS = []


class Resp:
    def __init__(self, status, cuerpo=None):
        self.status_code, self._c = status, cuerpo

    def json(self):
        return self._c


def _items(ids):
    return [{"code": 200, "body": {"id": i, "seller_custom_field": "S" + i, "inventory_id": "INV" + i,
                                   "available_quantity": 9, "shipping": {"logistic_type": "fulfillment"}}} for i in ids]


def _api(n, falla):
    """ML de mentira con n publicaciones; falla(ids, intento) -> status de error o None."""
    ids, intentos = [f"MLA{i}" for i in range(n)], {}

    def get(url, headers=None, params=None, timeout=None):
        if url.endswith("/items/search"):
            return Resp(200, {"paging": {"total": n}, "results": ids, "scroll_id": "x"})
        if "/inventories/" in url:
            return Resp(200, {"available_quantity": 7})
        clave = params["ids"]
        intentos[clave] = intentos.get(clave, 0) + 1
        mal = falla(clave.split(","), intentos[clave])
        return Resp(mal) if mal else Resp(200, _items(clave.split(",")))
    requests.get = get


def test_error_pasajero_espera_y_reintenta():
    for status in (403, 429, 500, 502, 503, 504):
        PAUSAS.clear()
        _api(20, lambda ids, i: status if i == 1 else None)
        assert len(core.ml_items_by_ids("t", [f"MLA{i}" for i in range(20)])) == 20
        assert PAUSAS[0] >= 3, status


def test_tanda_que_no_sale_se_parte():
    # La tanda de 20 nunca responde; de a 5, sí.
    _api(40, lambda ids, i: 502 if len(ids) == 20 and "MLA0" in ids else None)
    assert len(core.ml_catalogo_completo("t", 1)) == 40


def test_una_publicacion_mala_no_arrastra_a_las_demas():
    _api(1000, lambda ids, i: 502 if "MLA0" in ids else None)
    faltan = []
    assert len(core.ml_catalogo_completo("t", 1, faltan)) == 995
    assert faltan == [f"MLA{i}" for i in range(5)]


def _incompleta(f):
    try:
        f()
    except core.LecturaIncompleta:
        return True
    return False


def test_catalogo_incompleto_avisa():
    # Lo que pasaba el 21/12/2026: un tercio de las tandas sin respuesta y el resto bien.
    _api(300, lambda ids, i: 503 if int(ids[0][3:]) % 60 < 20 else None)
    assert _incompleta(lambda: core.ml_catalogo_completo("t", 1))


def test_mercado_libre_caido_corta_rapido():
    PAUSAS.clear()
    _api(4000, lambda ids, i: 503)
    assert _incompleta(lambda: core.ml_catalogo_completo("t", 1))
    assert sum(PAUSAS) < 600


def test_listado_cortado_avisa():
    paginas = [Resp(200, {"paging": {"total": 500}, "results": ["MLA1"], "scroll_id": "x"})]
    requests.get = lambda *a, **k: paginas.pop() if paginas else Resp(503)
    assert _incompleta(lambda: core.ml_scroll_item_ids("t", 1))


def test_borrada_no_se_reintenta():
    requests.get = lambda *a, **k: Resp(200, [{"code": 404, "body": {"message": "Item with id MLA1 not found"}}])
    faltan = []
    assert core.ml_items_by_ids("t", ["MLA1"], faltan) == {} and faltan == []


CONFIG = {"channels": {"ml_pret": {"label": "P", "user_id": 1, "type": "ml"}}}


def _base():
    core._ml_tokens["ml_pret"] = "t"
    tablas = {"repo_full_vivo": [{"sku": "VIEJO", "full_pret": 50, "full_lavan": 0, "actualizado_at": "2026-12-21"}],
              "repo_items_ml_cache": [{"item_id": "MLA0", "sku": "VIEJO"}]}
    daily_stock.db.select = lambda c, t, params=None: tablas[t]


def test_full_incompleto_conserva_lo_anterior():
    _base()
    _api(300, lambda ids, i: 503)
    stock, detalles = daily_stock.fetch_full(CONFIG, usar_anterior=True)
    assert stock["VIEJO"]["full_pret"] == 50 and detalles == {}
    assert _incompleta(lambda: daily_stock.fetch_full(CONFIG))  # el de cada hora no guarda nada


def test_publicacion_suelta_sin_leer_conserva_su_stock():
    _base()
    _api(1000, lambda ids, i: 502 if "MLA0" in ids else None)
    stock, _ = daily_stock.fetch_full(CONFIG)
    assert stock["VIEJO"]["full_pret"] == 50
    assert stock["SMLA500"]["full_pret"] == 7


def test_calculo_no_corre_con_catalogo_incompleto():
    _base()
    _api(300, lambda ids, i: 503)
    try:
        weekly_calc._fetch_catalog(CONFIG["channels"])
    except RuntimeError as e:
        assert "incompleto" in str(e)
    else:
        raise AssertionError("calculó igual")


if __name__ == "__main__":
    for nombre, fn in list(globals().items()):
        if nombre.startswith("test_"):
            fn()
            print("ok", nombre)
