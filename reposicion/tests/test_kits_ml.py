"""python3 -m reposicion.tests.test_kits_ml"""
from reposicion import kits_ml_core as k


def prod(up, grupo, precio, talle=None, color="Gris", full=10, dep=0, vendidas=5, sku=None, marca="Pret."):
    tipo = next(nombre for g, nombre in k.GRUPOS.values() if g == grupo)
    return {"up": up, "sku": sku or up, "grupo": grupo, "tipo": tipo, "talle": talle, "color": color,
            "familia": k.familia_color(color), "marca": marca, "precio": precio, "stock_full": full,
            "stock_deposito": dep, "vendidas": vendidas, "medidas": {}}


def test_talles():
    assert k.talle("Queen", "Juego Sábanas Queen Gris") == "Queen"
    assert k.talle("2 1/2 plazas", "Cubrecama Queen Size 2 1/2 Plazas") == "Queen"
    assert k.talle("1 1/2 plaza", "Acolchado Twin 1 1/2 Plaza 160 X 250") == "1½ plaza"
    assert k.talle("Súper king", "Cubrecolchón Super King") == "Super King"
    assert k.talle("2 plazas", "Sábanas 2 Plazas") == "2 plazas"
    assert k.talle("1 1/2 plaza", "Acolchado Estampa 1 1-2 Plaza Azul") == "1½ plaza"
    assert k.talle("2 1/2 plazas", "Sábanas Hoteleras 2 1-2 Plazas Blanco") == "Queen"
    assert k.talle("2 plazas", "Acolchado 170x240 2 Plazas") == "2 plazas"
    assert k.talle(None, "Sábanas 1 Plaza y media") == "1½ plaza"
    assert k.talle("King", "Sábanas sin medida en el nombre") == "King"
    assert k.talle("King", "Sábanas Queen") is None            # el título y la ficha no coinciden
    assert k.talle(None, "Cubrecama Queen / King") is None     # ambiguo
    assert k.talle(None, "Sábanas lisas") is None


def test_colores():
    assert k.familia_color("Visón - Beige") == "beige"
    assert k.familia_color("Gris perla") == "gris"
    assert k.familia_color("Azul petróleo") == "azul"
    assert k.familia_color("Multicolor") is None
    assert k.puntaje_color(["gris", "gris"]) == 2.0
    assert k.puntaje_color(["gris", "blanco", "gris"]) == 1.0
    assert k.puntaje_color(["gris", "azul"]) is None


def test_reglas():
    comp = [prod("s1", "sabanas", 30000, "Queen"), prod("s2", "sabanas", 30000, "King"),
            prod("c1", "cover", 50000, "Queen"), prod("c2", "cover", 50000, "Queen", color="Azul"),
            prod("t1", "cortina", 20000)]
    out = k.proponer(comp)
    claves = {(p["regla"], p["clave"]) for p in out}
    assert ("sabanas_cover", "c1|s1") in claves
    assert ("cover_cortina", "c1|t1") in claves
    assert ("sabanas_cover_cortina", "c1|s1|t1") in claves
    assert not any("s2" in c for r, c in claves if r != "cover_cortina")   # King no se mezcla con Queen
    assert not any("c2" in c for _, c in claves)                           # azul no combina con gris
    assert all(p["solo_full"] for p in out) and len({p["clave"] for p in out}) == len(out)
    p = next(p for p in out if p["clave"] == "c1|s1")
    assert p["suma_hoy"] == 80000 and p["precio_kit"] == 72000


def test_full_y_stock():
    comp = [prod("s1", "sabanas", 30000, "Queen", full=0, dep=9), prod("c1", "cover", 50000, "Queen"),
            prod("c2", "cover", 50000, "Queen", full=2, dep=0)]     # menos del mínimo: afuera
    out = k.proponer(comp)
    assert [(p["clave"], p["solo_full"]) for p in out] == [("c1|s1", False)]


def test_excluidas_repetidos_y_sku():
    comp = [prod("s1", "sabanas", 1000, "Queen", sku="A", full=1, dep=9), prod("s9", "sabanas", 900, "Queen", sku="A"),
            prod("c1", "cover", 2000, "Queen")]
    assert [p["clave"] for p in k.proponer(comp)] == ["c1|s9"]       # un producto por SKU: el que tiene Full
    assert k.proponer(comp, excluidas=["c1|s9"]) == []
    muchos = [prod("c1", "cover", 2000, "Queen")] + [prod(f"s{i}", "sabanas", 1000, "Queen") for i in range(10)]
    assert sum("c1" in p["clave"] for p in k.proponer(muchos)) == k.REPETIR_PRODUCTO


def test_titulo_y_paquete():
    a, b = prod("s", "sabanas", 1, "Queen"), prod("c", "cover", 1, "Queen")
    assert k.titulo_kit([a, b]) == "Kit Sábanas + Cubrecama Queen Gris Pret"
    largo = k.titulo_kit([a, b, prod("t", "cortina", 1, color="Visón - Beige Rayado Muy Largo")])
    assert len(largo) <= 60 and not largo.endswith("+")
    a["medidas"] = {"SELLER_PACKAGE_HEIGHT": "30 cm", "SELLER_PACKAGE_WIDTH": "20 cm", "SELLER_PACKAGE_LENGTH": "5 cm",
                    "SELLER_PACKAGE_WEIGHT": "1 kg"}
    b["medidas"] = {"SELLER_PACKAGE_HEIGHT": "10 cm", "SELLER_PACKAGE_WIDTH": "40 cm", "SELLER_PACKAGE_LENGTH": "35 cm",
                    "SELLER_PACKAGE_WEIGHT": "500 g"}
    assert k.paquete([a, b]) == "15x35x40,1500"
    assert k.paquete([a, prod("x", "cover", 1, "Queen")]) is None


def test_familias_nuevas():
    comp = [prod("f1", "funda_sillon", 100), prod("m1", "manta", 50), prod("m2", "manta", 50, color="Verde"),
            prod("b1", "cortina_bano", 10), prod("a1", "alfombra_bano", 10), prod("t1", "toalla", 10, color="Blanco"),
            prod("n1", "mantel", 10), prod("i1", "complemento_mesa", 10),
            prod("te", "termo", 10, color="Verde", marca="Sakura"), prod("ma", "mate", 10, color="Verde", marca="Sakura"),
            prod("ma2", "mate", 10, color="Rosa", marca="Sakura"), prod("ma3", "mate", 10, color="Verde", marca="Otra"),
            prod("cu", "cubiertos", 10, color="Acero", marca="Carol"), prod("ch", "cuchillos", 10, color="Negro", marca="Carol")]
    out = {p["clave"]: p for p in k.proponer(comp)}
    assert set(out) == {"f1|m1", "a1|b1", "a1|b1|t1", "i1|n1", "ma|te", "ch|cu"}   # color distinto o marca distinta: no
    assert out["ma|te"]["titulo"] == "Kit Termo + Mate Verde Sakura" and out["ma|te"]["regla"] == "bazar_mate"
    assert not k.se_puede_combinar("cortina_bano", "Set Cortina Baño Con Ganchos Y Alfombra")
    assert not k.se_puede_combinar("termo", "Jarra Térmica Sakura 1l") and k.se_puede_combinar("termo", "Termo Sakura 1l")
    assert not k.se_puede_combinar("mate", "Kit Sakura: Mate + Termo")


def test_cuerpos_y_precio_fuera_de_linea():
    assert k.cuerpos("Funda Sillón 1 Cuerpos 170x245") == "1 Cuerpo"
    assert k.cuerpos("Set Fundas De Sofá Sillón 2 Y 3 Cuerpos") == "2 y 3 Cuerpos"
    assert k.cuerpos("Funda para sillón") == ""
    f = {**prod("f1", "funda_sillon", 100), "titulo": "Funda Sillón 3 Cuerpos"}
    assert k.titulo_kit([f, prod("m1", "manta", 50)]) == "Kit Funda de Sillón + Manta 3 Cuerpos Gris Pret"
    caro, barato = prod("x", "toalla", 111000, sku="T", full=9), prod("y", "toalla", 26000, sku="T", full=0, dep=5)
    assert [c["up"] for c in k.sin_repetidos([caro, barato])] == ["y"]
    assert [c["up"] for c in k.sin_repetidos([caro, {**barato, "stock_deposito": 1}])] == ["x"]


def test_pantalla_conoce_todas_las_combinaciones():
    from pathlib import Path
    pantalla = (Path(__file__).parent.parent / "dashboard" / "kits" / "index.html").read_text()
    faltan = [r for r in k.REGLAS if f"{r}: '" not in pantalla]
    assert not faltan, faltan
    assert all(g in {x for x, _ in k.GRUPOS.values()} for grupos in k.REGLAS.values() for g in grupos)


def test_precio_minimo():
    pedidos = []

    def neto(p):   # 15 % de comisión; abajo de $33.000 cargo fijo, desde $33.000 envío a cargo del vendedor
        pedidos.append(p)
        return p * 0.85 - (3000 if p < 33000 else 10000)

    def revisar(costo, referencia):
        pedidos.clear()
        r = k.precio_minimo(neto, costo, referencia)
        assert len(pedidos) <= 25, len(pedidos)
        for limite in (r["minimo"], r["pierde_hasta"]):
            if limite and limite != 33000:
                assert neto(limite) >= costo > neto(limite - 40), (costo, limite)
        return r

    r = revisar(50000, 65000)                       # solo se gana arriba de $33.000
    assert r == {"minimo": 70590, "pierde_hasta": None}
    r = revisar(10000, 60000)                       # se gana abajo, y arriba ya en $33.000
    assert r["minimo"] == 15300 and r["pierde_hasta"] is None
    r = revisar(24000, 60000)                       # se gana abajo, pero al pasar a $33.000 vuelve a perder
    assert r["minimo"] == 31770 and r["pierde_hasta"] == 40000
    r = revisar(26000, 20000)                       # abajo no alcanza ni en $32.999
    assert r == {"minimo": 42360, "pierde_hasta": None}
    assert k.precio_minimo(neto, None, 50000) is None
    assert k.precio_minimo(lambda p: None, 1000, 50000) is None


def test_precios_de_los_publicados():
    from reposicion import db, kits_ml_sync as s

    class ML:
        def get(self, path, **_):
            item = path.split("/")[2]
            if item == "MLA3":
                return 404, {}
            if path.endswith("sale_price"):
                return 200, {"amount": {"MLA1": 100.5, "MLA2": 200}[item]}
            return 200, {"price": 300}

    escrito, original = [], db.patch
    db.patch = lambda config, tabla, filtro, cuerpo: escrito.append((filtro, cuerpo))
    try:
        comp = lambda *ids: [{"item_id": i, "precio": 1, "sku": i} for i in ids]
        n = s.actualizar_publicados({}, ML(), [
            {"id": 1, "estado": "publicada", "componentes": comp("MLA1", "MLA2")},
            {"id": 2, "estado": "publicada", "componentes": comp("MLA1", "MLA3")},   # falta un precio: no se toca
            {"id": 3, "estado": "descartada", "componentes": comp("MLA1")}])
    finally:
        db.patch = original
    assert n == 1 and escrito[0][0] == {"id": "eq.1"} and escrito[0][1]["suma_hoy"] == 300.5
    assert [c["precio"] for c in escrito[0][1]["componentes"]] == [100.5, 200] and escrito[0][1]["componentes"][0]["sku"] == "MLA1"


if __name__ == "__main__":
    for nombre, f in list(globals().items()):
        if nombre.startswith("test_"):
            f()
            print("ok", nombre)
