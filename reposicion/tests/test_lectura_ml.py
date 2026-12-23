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
    return [{"id": i, "status_code": 200, "body": {"id": i, "seller_custom_field": "S" + i, "inventory_id": "INV" + i,
                                   "available_quantity": 9, "shipping": {"logistic_type": "fulfillment"}}} for i in ids]


def _api(n, falla):
    """ML de mentira con n publicaciones; falla(ids, intento) -> status de error o None."""
    ids, intentos = [f"MLA{i}" for i in range(n)], {}

    def get(url, headers=None, params=None, timeout=None):
        if url.endswith("/items/search"):
            return Resp(200, {"paging": {"total": n}, "results": ids, "scroll_id": "x"})
        if "/inventories/" in url:
            return Resp(200, {"available_quantity": 7})
        assert url.endswith("/items/bulk"), url  # la consulta vieja /items?ids= ya no existe (410)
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
    requests.get = lambda *a, **k: Resp(200, [{"id": "MLA1", "status_code": 404}])
    faltan = []
    assert core.ml_items_by_ids("t", ["MLA1"], faltan) == {} and faltan == []


def test_formato_viejo_tambien_se_entiende():
    requests.get = lambda *a, **k: Resp(200, [{"code": 200, "body": {"id": "MLA1"}},
                                              {"code": 404, "body": {"message": "Item with id MLA2 not found"}}])
    faltan = []
    assert list(core.ml_items_by_ids("t", ["MLA1", "MLA2"], faltan)) == ["MLA1"] and faltan == []


def test_variante_full_sin_sku_se_relee_de_a_una():
    full = {"logistic_type": "fulfillment"}
    sin = {"id": "MLA1", "shipping": full, "variations": [{"id": 1, "inventory_id": "I1", "available_quantity": 3}]}
    con = {**sin, "variations": [{"id": 1, "inventory_id": "I1", "available_quantity": 3,
                                  "attributes": [{"id": "SELLER_SKU", "value_name": "S1"}]}]}
    pedidas = []

    def get(url, params=None, **k):
        pedidas.append(url)
        if url.endswith("/items/bulk"):
            return Resp(200, [{"id": "MLA1", "status_code": 200, "body": sin}])
        return Resp(200, con) if url.endswith("/items/MLA1") else Resp(404)
    requests.get = get
    d = core.ml_items_by_ids("t", ["MLA1"])
    assert dict(core.ml_stock_by_sku(d)[0]) == {"S1": 3} and pedidas[-1].endswith("/items/MLA1")
    requests.get = lambda url, **k: Resp(200, [{"id": "MLA1", "status_code": 200, "body": sin}]) \
        if url.endswith("/bulk") else Resp(503)
    faltan = []
    core.ml_items_by_ids("t", ["MLA1"], faltan)
    assert faltan == ["MLA1"]  # no se pudo releer: no se cuenta como 0


CONFIG = {"channels": {"ml_pret": {"label": "P", "user_id": 1, "type": "ml"}}}


def _base():
    core._ml_tokens["ml_pret"] = "t"
    tablas = {"repo_full_vivo": [{"sku": "VIEJO", "full_pret": 50, "full_lavan": 0, "actualizado_at": "2026-12-21"}],
              "repo_items_ml_cache": [{"item_id": "MLA0", "sku": "VIEJO"}]}
    daily_stock.db.select = lambda c, t, params=None: tablas.get(t, [])
    daily_stock.db.upsert = lambda c, t, filas, on_conflict: tablas.__setitem__(t, filas)
    return tablas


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


def _var(inv, sku, q):
    return {"inventory_id": inv, "seller_custom_field": sku, "available_quantity": q}


def test_pools_igual_que_el_stock_por_sku():
    full = {"logistic_type": "fulfillment"}
    d = {"a": {"id": "a", "shipping": full, "variations": [_var("I1", "S1", 5), _var("I2", "S2", 7), _var(None, "S3", 9)]},
         "b": {"id": "b", "shipping": full, "seller_custom_field": "S1", "inventory_id": "I1", "available_quantity": 5},
         "c": {"id": "c", "shipping": full, "seller_custom_field": "S1", "inventory_id": "I4", "available_quantity": 2},
         "d": {"id": "d", "shipping": {"logistic_type": "cross_docking"}, "seller_custom_field": "S9", "inventory_id": "I9"}}
    pools = core.ml_full_pools(d)
    assert pools == {"I1": "S1", "I2": "S2", "I4": "S1"}
    cant, suma = {"I1": 5, "I2": 7, "I4": 2}, {}
    for i, s in pools.items():
        suma[s] = suma.get(s, 0) + cant[i]
    assert suma == dict(core.ml_stock_by_sku(d)[0])


def test_liviana_no_lee_publicaciones():
    tablas = _base()
    _api(1000, lambda ids, i: None)
    completo, _ = daily_stock.fetch_full(CONFIG)
    assert len(tablas["repo_full_pools"]) == 1000

    def solo_inventario(url, **k):
        assert "/inventories/" in url, url
        return Resp(200, {"available_quantity": 7})
    requests.get = solo_inventario
    assert dict(daily_stock.fetch_full_liviano(CONFIG)) == dict(completo)


def test_diario_usa_depositos_si_no_hay_catalogo():
    tablas = _base()
    tablas["repo_full_pools"] = [{"inventory_id": "I1", "sku": "S1", "visto_at": "2"}, {"inventory_id": "I0", "sku": "S0", "visto_at": "1"}]
    _api(300, lambda ids, i: 503)
    stock, _ = daily_stock.fetch_full(CONFIG, usar_anterior=True)
    assert {k: v["full_pret"] for k, v in stock.items()} == {"S1": 7}


def test_liviana_sin_respuesta_no_da_cero():
    tablas = _base()
    assert _incompleta(lambda: daily_stock.fetch_full_liviano(CONFIG))  # sin depósitos guardados
    tablas["repo_full_pools"] = [{"inventory_id": f"I{i}", "sku": "VIEJO" if i == 0 else f"S{i}", "visto_at": "1"} for i in range(100)]
    requests.get = lambda url, **k: Resp(429) if "/I0/" in url else Resp(200, {"available_quantity": 4})
    r = daily_stock.fetch_full_liviano(CONFIG)
    assert r["VIEJO"]["full_pret"] == 50 and r["S5"]["full_pret"] == 4
    requests.get = lambda url, **k: Resp(429)
    assert _incompleta(lambda: daily_stock.fetch_full_liviano(CONFIG))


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
