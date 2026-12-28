"""python3 -m reposicion.tests.test_rev_pret_publicaciones  (sin red: Mercado Libre es de mentira)"""
import os

os.environ.setdefault("CONFIG_JSON", '{"supabase": {"url": "http://x", "service_role_key": "x"}, "channels": {}}')
from reposicion import rev_pret_publicaciones_sync as m  # noqa: E402

SKU = [{"id": "SELLER_SKU", "value_name": "A1"}]


def test_lote_nuevo_y_relectura():
    pedidos = []

    def pedir(ruta, _tok):
        pedidos.append(ruta)
        if ruta.startswith("/items/bulk?ids="):
            return [{"status_code": 200, "body": {"id": "MLA1", "attributes": SKU}},
                    {"status_code": 200, "body": {"id": "MLA2", "variations": [{"id": 5}]}},
                    {"status_code": 404, "body": {"id": "MLA3"}}]
        return {"id": "MLA2", "variations": [{"id": 5, "attributes": SKU}]}

    r = m.leer_lote(["MLA1", "MLA2", "MLA3"], "t", pedir)
    assert [x["id"] for x in r] == ["MLA1", "MLA2"]
    assert m.filas_de_item(r[1], "hoy")[0]["sku"] == "A1"
    assert pedidos[1:] == ["/items/MLA2?include_attributes=all"], pedidos


if __name__ == "__main__":
    test_lote_nuevo_y_relectura()
    print("ok")
