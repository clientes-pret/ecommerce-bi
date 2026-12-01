"""
Armado de propuestas de kits virtuales para Mercado Libre (Pret a Home). Solo cuentas: sin red ni base.

Reglas pedidas por el usuario (30/11/2026):
  - productos distintos, del mismo talle cuando son de cama (Queen con Queen);
  - cama: sábanas + cover, cover + cortinas, sábanas + cover + cortinas
    ("cover" = cubrecama quilt, acolchado o funda de acolchado);
  - más variedad: sillón, baño, mesa y bazar (ver REGLAS);
  - además, kits 100 % Full (todos los componentes con stock en Full);
  - precio del kit = 10 % menos que la suma de lo que el cliente paga HOY por separado.
Criterios agregados: en textiles los colores tienen que combinar (misma familia, o uno blanco); en bazar los dos
productos son de la misma marca y, si ambos tienen color conocido, también combinan.

Pedidas el 1/12/2026:
  - toallas de la misma marca y modelo en colores distintos (2 o 3);
  - sábanas blancas + cover de color;
  - cubiertos + individuales, y cubiertos + repasador + mantel (repasador y mantel combinan entre sí);
  - sábanas + cover + toallas.
"""

import math
import re
import unicodedata

DESCUENTO = 0.10
STOCK_MINIMO = 3
PRECIO_FUERA_DE_LINEA = 1.5
POR_GRUPO = 25          # propuestas como máximo por combinación de cama y tipo (Full / resto)
POR_GRUPO_OTRAS = 12    # y por combinación de las demás familias
REPETIR_PRODUCTO = 2    # veces que un mismo producto puede aparecer en cada grupo
REPETIR_EN_TOTAL = 6    # y en toda la lista
ENVIO_GRATIS_DESDE = 33000

# rubro de ML → (grupo, nombre que va en el título del kit)
GRUPOS = {
    "MLA-BED_SHEETS": ("sabanas", "Sábanas"),
    "MLA-QUILTS_AND_COVERLETS": ("cover", "Cubrecama"),
    "MLA-COMFORTERS": ("cover", "Acolchado"),
    "MLA-COMFORTER_COVERS": ("cover", "Funda de Acolchado"),
    "MLA-MANUAL_INDOOR_CURTAINS_AND_BLINDS": ("cortina", "Cortinas"),
    "MLA-SOFA_FUTON_AND_ARMCHAIR_COVERS": ("funda_sillon", "Funda de Sillón"),
    "MLA-DECORATIVE_BLANKETS": ("manta", "Manta"),
    "MLA-SHOWER_CURTAINS": ("cortina_bano", "Cortina de Baño"),
    "MLA-TOILET_RUGS": ("alfombra_bano", "Alfombra de Baño"),
    "MLA-BATH_TOWELS": ("toalla", "Toallas"),
    "MLA-TABLECLOTHS": ("mantel", "Mantel"),
    "MLA-PLACEMATS": ("individual", "Individuales"),
    "MLA-FABRIC_NAPKINS": ("complemento_mesa", "Servilletas"),
    "MLA-TABLE_RUNNERS": ("complemento_mesa", "Camino de Mesa"),
    "MLA-KITCHEN_TOWELS": ("repasador", "Repasador"),
    "MLA-FLATWARE_KITS": ("cubiertos", "Cubiertos"),
    "MLA-KITCHEN_KNIVES": ("cuchillos", "Cuchillos"),
    "MLA-THERMOSES": ("termo", "Termo"),
    "MLA-MATE_GOURDS": ("mate", "Mate"),
    "MLA-DRINK_JUGS": ("jarra", "Jarra"),
    "MLA-DRINKING_GLASSES": ("vasos", "Vasos"),
    "MLA-KITCHEN_POTS": ("olla", "Olla"),
    "MLA-KITCHEN_COOKWARE_KITS": ("olla", "Batería de Cocina"),
    "MLA-FRYING_PANS_WOKS_GRIDDLES_AND_GRILL_PANS": ("sarten", "Sartén"),
    "MLA-MANUAL_COFFEE_MAKERS": ("cafetera", "Cafetera"),
    "MLA-MUGS": ("tazas", "Tazas"),
}
CON_TALLE = {"sabanas", "cover"}
# El orden importa: las primeras eligen antes y se quedan con las combinaciones que comparten con las de abajo.
# Un lugar puede aceptar varios grupos, separados por "|".
REGLAS = {
    "sabanas_blancas_cover": ("sabanas", "cover"),
    "sabanas_cover_toalla": ("sabanas", "cover", "toalla"),
    "toallas_2": ("toalla", "toalla"),
    "toallas_3": ("toalla", "toalla", "toalla"),
    "mesa_cubiertos_individuales": ("cubiertos", "individual"),
    "mesa_cubiertos_repasador_mantel": ("cubiertos", "repasador", "mantel"),
    "sabanas_cover": ("sabanas", "cover"),
    "cover_cortina": ("cover", "cortina"),
    "sabanas_cover_cortina": ("sabanas", "cover", "cortina"),
    "sillon_manta": ("funda_sillon", "manta"),
    "bano_cortina_alfombra": ("cortina_bano", "alfombra_bano"),
    "bano_completo": ("cortina_bano", "alfombra_bano", "toalla"),
    "mesa_mantel": ("mantel", "complemento_mesa|individual"),
    "bazar_cubiertos": ("cubiertos", "cuchillos"),
    "bazar_mate": ("termo", "mate"),
    "bazar_jarra": ("jarra", "vasos"),
    "bazar_cocina": ("olla", "sarten"),
    "bazar_cafe": ("cafetera", "tazas"),
}
CAMA = ("sabanas_blancas_cover", "sabanas_cover_toalla", "sabanas_cover", "cover_cortina", "sabanas_cover_cortina")


def se_puede_combinar(grupo, titulo):
    """Productos que por el nombre no corresponden: infantiles, juegos que ya traen la otra pieza, jarras en "termos"."""
    t = sin_acentos(titulo)
    if "infantil" in t:
        return False
    if grupo == "cortina_bano" and "alfombra" in t:
        return False
    if grupo == "termo" and ("jarra" in t or "termo" not in t):
        return False
    if grupo in ("termo", "mate") and t.startswith("kit"):
        return False
    return True


def sin_acentos(texto):
    return "".join(c for c in unicodedata.normalize("NFD", str(texto or "").lower()) if unicodedata.category(c) != "Mn")


# El orden importa: "2 1/2 plazas" antes que "2 plazas", "super king" antes que "king". Lo encontrado se tacha.
_TALLES = (
    (r"super\s*king", "Super King"),
    (r"king", "King"),
    (r"queen", "Queen"),
    (r"(?<![\d/])2\s*(?:1/2|½|\s*y\s*media)\s*(?:plazas?|pl\b)", "Queen"),
    (r"(?<![\d/])2\s*plazas?\s*y\s*media", "Queen"),
    (r"twin", "1½ plaza"),
    (r"(?<![\d/])1\s*(?:1/2|½|\s*y\s*media)\s*(?:plazas?|pl\b)", "1½ plaza"),
    (r"(?<![\d/])1\s*plaza\s*y\s*media", "1½ plaza"),
    (r"(?<![\d/])2\s*plazas?", "2 plazas"),
    (r"(?<![\d/])1\s*plaza", "1 plaza"),
)


def talles_en(texto):
    # En muchos títulos "1 1/2" está escrito "1 1-2".
    t, hallados = re.sub(r"(?<!\d)([12])\s*1\s*-\s*2(?!\d)", r"\1 1/2", sin_acentos(texto)), set()
    for patron, talle in _TALLES:
        t, n = re.subn(patron, " ", t)
        if n:
            hallados.add(talle)
    return hallados


def talle(atributo, titulo):
    """Talle normalizado, o None si no se sabe o si el título y la ficha no coinciden (mejor no proponerlo)."""
    de_titulo, de_ficha = talles_en(titulo), talles_en(atributo)
    if len(de_titulo) > 1 or len(de_ficha) > 1:
        return None
    if de_titulo and de_ficha and de_titulo != de_ficha:
        return None
    return next(iter(de_titulo or de_ficha), None)


_FAMILIAS = (
    ("multicolor", None), ("estampad", None),
    ("blanco", "blanco"), ("white", "blanco"), ("crudo", "blanco"), ("marfil", "blanco"),
    ("gris", "gris"), ("perla", "gris"), ("plata", "gris"), ("cemento", "gris"),
    ("beige", "beige"), ("natural", "beige"), ("vison", "beige"), ("nude", "beige"), ("arena", "beige"), ("camel", "beige"),
    ("tostado", "beige"), ("crema", "beige"), ("manteca", "beige"), ("marron", "beige"), ("chocolate", "beige"),
    ("azul", "azul"), ("marino", "azul"), ("aero", "azul"), ("celeste", "azul"), ("petroleo", "azul"), ("agua", "azul"),
    ("verde", "verde"), ("rosa", "rosa"), ("rose", "rosa"), ("bordo", "rojo"), ("rojo", "rojo"), ("negro", "negro"),
    ("violeta", "violeta"), ("purpura", "violeta"), ("lila", "violeta"), ("mostaza", "amarillo"), ("amarillo", "amarillo"),
    ("ocre", "amarillo"), ("naranja", "naranja"), ("terracota", "naranja"), ("ladrillo", "naranja"), ("salmon", "naranja"),
)


def familia_color(color):
    """Familia del primer color nombrado ("Visón - Beige" → beige; "Gris perla" → gris)."""
    t = sin_acentos(color)
    mejor = None
    for palabra, familia in _FAMILIAS:
        i = t.find(palabra)
        if i >= 0 and familia is None:
            return None
        if i >= 0 and (mejor is None or i < mejor[0]):
            mejor = (i, familia)
    return mejor[1] if mejor else None


def puntaje_color(familias):
    """None si no combinan; si combinan, cuanto más parejos, más alto."""
    if any(f is None for f in familias):
        return None
    sin_blanco = {f for f in familias if f != "blanco"}
    if len(sin_blanco) > 1:
        return None
    return 2.0 if len(set(familias)) == 1 else 1.0


def componente(item, up, apto, variacion=None):
    """Junta la publicación (catálogo de ML) con lo que dice la búsqueda de aptos para kit. None si no sirve."""
    grupo = GRUPOS.get(item.get("domain_id"))
    if not grupo:
        return None
    attrs = dict(item.get("attrs") or {})
    if variacion:
        attrs.update(variacion.get("attrs") or {})
        attrs.update(variacion.get("combo") or {})
    precio = (item.get("venta") or {}).get("amount") or (variacion or {}).get("price") or item.get("price")
    if not precio or item.get("status") != "active" or item.get("condition") != "new":
        return None
    stock = {l.get("type"): l.get("quantity") or 0 for l in (apto.get("stock") or {}).get("locations") or []}
    titulo = apto.get("title") or item.get("title") or ""
    t = talle(attrs.get("MATTRESS_SIZE"), titulo) if grupo[0] in CON_TALLE else None
    if (grupo[0] in CON_TALLE and not t) or not se_puede_combinar(grupo[0], titulo):
        return None
    color = attrs.get("COLOR") or attrs.get("MAIN_COLOR") or ""
    return {
        "up": up, "item_id": item["id"], "sku": attrs.get("SELLER_SKU") or item.get("seller_custom_field") or "",
        "titulo": titulo, "grupo": grupo[0], "tipo": grupo[1], "talle": t, "color": color,
        "familia": familia_color(color), "marca": attrs.get("BRAND") or "", "precio": round(float(precio), 2),
        "precio_base": (variacion or {}).get("price") or item.get("price"),   # el de la publicación, para detectar ofertas del día
        "stock_full": stock.get("meli_facility", 0), "stock_deposito": stock.get("selling_address", 0),
        "foto": (apto.get("thumbnail") or {}).get("secure_url") or item.get("foto"),
        "foto_id": (apto.get("thumbnail") or {}).get("id"), "categoria": item.get("category_id"),
        "tipo_publicacion": item.get("listing_type_id"), "logistica": item.get("logistica"),
        "medidas": {k: attrs.get(k) for k in ("SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH",
                                              "SELLER_PACKAGE_WEIGHT") if attrs.get(k)},
        "vendidas": item.get("sold_quantity") or 0,
    }


def stock_de(c, solo_full):
    return c["stock_full"] if solo_full else c["stock_full"] + c["stock_deposito"]


def sin_repetidos(componentes):
    """Un solo producto de ML por SKU: el que más stock tiene en Full, después en total, después el que más vendió.
    Si el mismo SKU está en varias publicaciones, las que valen mucho más que la más barata con stock no entran."""
    sku_de = lambda c: c["sku"].strip().upper() or c["up"]
    minimo = {}
    for c in componentes:
        if c["stock_full"] + c["stock_deposito"] >= STOCK_MINIMO:
            minimo[sku_de(c)] = min(c["precio"], minimo.get(sku_de(c), c["precio"]))
    mejor = {}
    for c in componentes:
        k = sku_de(c)
        if k in minimo and c["precio"] > minimo[k] * PRECIO_FUERA_DE_LINEA:
            continue
        orden = (c["stock_full"] > 0, c["stock_full"] + c["stock_deposito"], c["vendidas"], c["up"])
        if k not in mejor or orden > mejor[k][0]:
            mejor[k] = (orden, c)
    return [c for _, c in mejor.values()]


def marca_de(c):
    m = sin_acentos(c["marca"]).strip(" .")
    if m.startswith("pret"):
        return "pret"
    return "cannon" if m.startswith("cannon") else m   # "Cannon Home" es la misma marca


def _cantidad(titulo):
    """Cuántas unidades dice el nombre ("Set X3"); 1 si no dice. No confunde medidas como "70x140" o "X 90cm"."""
    m = re.search(r"\bx\s*([2-9])\b(?!\s*cm)", sin_acentos(titulo))
    return int(m.group(1)) if m else 1


def modelo_toalla(titulo):
    """(tipo, gramaje, unidades): dos toallas son "el mismo modelo" si coinciden los tres (y la marca)."""
    t = sin_acentos(titulo)
    gramos = re.search(r"\b([3-9]\d{2})\s*(?:g|gr|grs|gramos)\b", t)
    if "toallon" in t:
        tipo = "juego" if re.search(r"toalla\b", t) else "toallon"
    else:
        tipo = "toalla"
    if "secado rapido" in t:
        tipo += " secado rapido"
    return tipo, gramos.group(1) if gramos else "", _cantidad(t)


def color_de_kit(regla, partes):
    """Puntaje de la combinación, o None si esas piezas no van juntas (color, marca o modelo, según la regla)."""
    familias = [c["familia"] for c in partes]
    if regla.startswith("toallas_"):   # misma marca y modelo, colores distintos
        if len({(marca_de(c), modelo_toalla(c["titulo"])) for c in partes}) != 1 or not marca_de(partes[0]):
            return None
        return 2.0 if None not in familias and len(set(familias)) == len(familias) else None
    if regla == "sabanas_blancas_cover":
        if familias[0] != "blanco" or any(f == "blanco" for f in familias[1:]):
            return None
        return 2.0
    if regla.startswith("mesa_cubiertos_"):   # los cubiertos van con cualquier color; los textiles combinan entre sí
        telas = [c["familia"] for c in partes if c["grupo"] != "cubiertos" and c["familia"]]
        if len(telas) < 2:
            return 0.0
        return puntaje_color(telas)
    if regla == "sabanas_cover_toalla" and any("secado rapido" in sin_acentos(c["titulo"]) for c in partes):
        return None
    if not regla.startswith("bazar_"):
        return puntaje_color(familias)
    marcas = {marca_de(c) for c in partes}
    if len(marcas) != 1 or marcas == {""}:
        return None
    conocidas = [f for f in familias if f]
    if len(conocidas) < len(familias):
        return 0.0
    return puntaje_color(conocidas)


def cuerpos(titulo):
    """"3 Cuerpos", "1 y 2 Cuerpos" o "" según el nombre de la funda."""
    m = re.search(r"(\d(?:\s*y\s*\d)?)\s*cuerpos?", sin_acentos(titulo))
    if not m:
        return ""
    n = re.sub(r"\s*y\s*", " y ", m.group(1))
    return f"{n} Cuerpo" if n == "1" else f"{n} Cuerpos"


def _cortar(palabras):
    """Máximo 60 letras (límite de ML), sin cortar palabras ni terminar en un "+" o una "y"."""
    out = ""
    for p in " ".join(x for x in palabras if x).split():
        if len(out) + len(p) + 1 > 60:
            break
        out = f"{out} {p}".strip()
    return re.sub(r"(\s+(\+|y))+$", "", out)


def _titulo_toallas(partes):
    tipo, gramos, unidades = modelo_toalla(partes[0]["titulo"])
    nombre = {"juego": "Juegos de Toallas", "toallon": "Toallones", "toalla": "Toallas"}[tipo.split()[0]]
    if unidades > 1:
        nombre = f"Packs x{unidades} {nombre.split()[0]}"
    marca = marca_de(partes[0]).title()
    colores = [c["color"].strip().title() for c in partes]
    inicio = ["Kit", str(len(partes)), nombre, marca, f"{gramos}g" if gramos else ""]
    completo = " ".join(x for x in inicio + [", ".join(colores[:-1]), "y", colores[-1]] if x)
    # Un nombre cortado dejaría un color afuera: si no entran todos, se dice cuántos son.
    return completo if len(completo) <= 60 else _cortar(inicio + [f"{len(partes)} Colores"])


def titulo_kit(partes, regla=""):
    """Nombre para ML (máximo 60 letras), sin cortar palabras."""
    if regla.startswith("toallas_"):
        return _titulo_toallas(partes)
    nombre = {}
    if regla == "sabanas_blancas_cover":
        nombre = {0: "Sábanas Blancas", 1: f'{partes[1]["tipo"]} {partes[1]["color"].strip().title()}'}
    for i, c in enumerate(partes):
        if c["grupo"] == "cubiertos":
            piezas = re.search(r"\bx\s*(\d{2})\b|\b(\d{2})\s*piezas", sin_acentos(c.get("titulo", "")))
            if piezas:
                nombre[i] = f"Cubiertos {piezas.group(1) or piezas.group(2)} Piezas"
        if c["grupo"] == "repasador" and _cantidad(c.get("titulo", "")) > 1:
            nombre[i] = "Repasadores"
    nombres = " + ".join(nombre.get(i, c["tipo"]) for i, c in enumerate(partes))
    medida = next((c["talle"] for c in partes if c["talle"]), "")
    medida = {"1½ plaza": "1 1/2 Plaza", "2 plazas": "2 Plazas", "1 plaza": "1 Plaza"}.get(medida, medida)
    for c in partes:  # en fundas de sillón el comprador necesita saber para cuántos cuerpos es
        if c["grupo"] == "funda_sillon":
            medida = cuerpos(c.get("titulo", ""))
    colores = []
    mesa = regla.startswith("mesa_cubiertos_")   # el color que distingue al kit es el de los textiles
    for c in (x for x in partes if not (mesa and x["grupo"] == "cubiertos")):
        color = c["color"].strip().title()
        if color and color not in colores and sin_acentos(color) != "unico":
            colores.append(color)
    palabras = ["Kit", nombres, medida]
    if len(colores) == 1 and regla != "sabanas_blancas_cover":
        palabras.append(colores[0])
    marcas = {marca_de(c) for c in partes}
    if len(marcas) == 1 and marcas != {""}:
        palabras.append("Pret" if marcas == {"pret"} else partes[0]["marca"].strip().title())
    return _cortar(palabras)


def clave(partes):
    return "|".join(sorted(c["up"] for c in partes))


def precio_kit(partes, descuento=DESCUENTO):
    return float(math.floor(sum(c["precio"] for c in partes) * (1 - descuento)))


def _puntaje(partes, color):
    ventas = sum(math.log1p(c["vendidas"]) for c in partes) / len(partes)
    stock = min(min(c["stock_full"] + c["stock_deposito"] for c in partes), 30) / 30
    marca = 0.5 if len({sin_acentos(c["marca"])[:4] for c in partes}) == 1 else 0
    return round(ventas + color + stock + marca, 4)


def _combinaciones(regla, por_grupo):
    grupos = REGLAS[regla]
    armadas = [[]]
    for g in grupos:
        siguiente = []
        for parcial in armadas:
            for c in (c for opcion in g.split("|") for c in por_grupo.get(opcion, [])):
                medida = next((p["talle"] for p in parcial if p["talle"]), None)
                if c["talle"] and medida and c["talle"] != medida:
                    continue
                if parcial and color_de_kit(regla, parcial + [c]) is None:
                    continue
                siguiente.append(parcial + [c])
        armadas = siguiente
    return armadas


def proponer(componentes, excluidas=(), repetir=REPETIR_PRODUCTO):
    """Lista de propuestas. `excluidas` = claves ya publicadas o descartadas (no vuelven a ocupar lugar)."""
    unicos = sin_repetidos(componentes)
    vistas, out, usos_total = set(excluidas), [], {}
    for solo_full in (True, False):
        disponibles = [c for c in unicos if stock_de(c, solo_full) >= STOCK_MINIMO]
        # Con tres productos las combinaciones se disparan: se toman los 60 más vendidos de cada grupo.
        por_grupo = {}
        for c in sorted(disponibles, key=lambda x: (-x["vendidas"], x["up"])):
            por_grupo.setdefault(c["grupo"], []).append(c)
        for regla in REGLAS:
            por_grupo_max = POR_GRUPO if regla in CAMA else POR_GRUPO_OTRAS
            fuente = por_grupo if len(REGLAS[regla]) < 3 else {g: l[:60] for g, l in por_grupo.items()}
            candidatas = []
            for partes in _combinaciones(regla, fuente):
                color = color_de_kit(regla, partes)
                if color is None or len({c["sku"] or c["up"] for c in partes}) != len(partes):
                    continue
                candidatas.append((_puntaje(partes, color), clave(partes), partes))
            usos, usos_talle, elegidas = {}, {}, 0
            # Dos vueltas: la primera reparte entre talles (para que no salga todo Queen), la segunda completa.
            candidatas.sort(key=lambda x: (-x[0], x[1]))
            for tope_talle in (max(1, por_grupo_max // 4), por_grupo_max):
                for puntos, k, partes in candidatas:
                    if elegidas >= por_grupo_max:
                        break
                    medida = next((c["talle"] for c in partes if c["talle"]), "")
                    todo_full = all(c["stock_full"] >= STOCK_MINIMO for c in partes)
                    if k in vistas or (not solo_full and todo_full) or usos_talle.get(medida, 0) >= tope_talle:
                        continue
                    if any(usos.get(c["up"], 0) >= repetir or usos_total.get(c["up"], 0) >= REPETIR_EN_TOTAL for c in partes):
                        continue
                    vistas.add(k)
                    for c in partes:
                        usos[c["up"]] = usos.get(c["up"], 0) + 1
                        usos_total[c["up"]] = usos_total.get(c["up"], 0) + 1
                    usos_talle[medida] = usos_talle.get(medida, 0) + 1
                    elegidas += 1
                    out.append({
                        "clave": k, "regla": regla, "solo_full": solo_full, "talle": medida or None,
                        "titulo": titulo_kit(partes, regla), "componentes": partes, "puntaje": puntos,
                        "suma_hoy": round(sum(c["precio"] for c in partes), 2), "precio_kit": precio_kit(partes),
                    })
    return out


def _cruce(neto, costo, desde, hasta, inicio):
    """Precio (redondeado a $10 hacia arriba) entre `desde` y `hasta` desde el que lo que queda cubre el costo."""
    def falta(p):
        n = neto(p)
        return None if n is None else costo - n

    p = min(max(inicio, desde), hasta or inicio * 100)
    f, pendiente = falta(p), -0.84   # cada peso de precio deja unos 84 centavos: se corrige con lo que contesta ML
    for _ in range(10):
        if f is None:
            return None
        nuevo = min(max(p - f / pendiente, desde), hasta or p * 100)
        if abs(nuevo - p) <= 5:
            break
        fn = falta(nuevo)
        if fn is not None and (fn - f) / (nuevo - p) < -0.2:
            pendiente = (fn - f) / (nuevo - p)
        p, f = nuevo, fn
    p = math.ceil(p / 10) * 10
    for _ in range(12):
        if hasta:
            p = min(p, hasta)
        f = falta(p)
        if f is None:
            return None
        if f <= 0:
            return int(p)
        p = math.ceil((p + max(f, 10)) / 10) * 10
    return None


def precio_minimo(neto, costo, referencia):
    """Desde qué precio el kit no pierde (antes de impuestos). `neto(precio)` = lo que queda después de comisión y envío.

    En $33.000 el envío pasa a pagarlo el vendedor, así que puede haber dos tramos: `minimo` (el precio más bajo que no
    pierde) y, si es menor a $33.000 pero desde $33.000 vuelve a perder, `pierde_hasta` (desde ahí vuelve a ganar).
    None si no se puede saber."""
    if costo is None or neto(ENVIO_GRATIS_DESDE - 1) is None:
        return None
    tope = ENVIO_GRATIS_DESDE - 1
    bajo = None
    if neto(tope) >= costo:
        bajo = _cruce(neto, costo, 100, tope, min(referencia, tope))
    en_umbral = neto(ENVIO_GRATIS_DESDE)
    if en_umbral is None:
        return None
    if en_umbral >= costo:
        alto = ENVIO_GRATIS_DESDE
    else:
        alto = _cruce(neto, costo, ENVIO_GRATIS_DESDE, None, max(referencia, ENVIO_GRATIS_DESDE))
    if bajo is None:
        return None if alto is None else {"minimo": alto, "pierde_hasta": None}
    return {"minimo": bajo, "pierde_hasta": alto if alto and alto > ENVIO_GRATIS_DESDE else None}


def paquete(partes):
    """Medidas del paquete del kit para estimar el envío: se apilan por el lado más chico y se suman los pesos."""
    lados, peso = [0.0, 0.0, 0.0], 0.0
    for c in partes:
        m = c.get("medidas") or {}
        try:
            d = sorted(float(m[f"SELLER_PACKAGE_{k}"].split()[0]) for k in ("HEIGHT", "WIDTH", "LENGTH"))
            g = float(m["SELLER_PACKAGE_WEIGHT"].split()[0])
            if "kg" in m["SELLER_PACKAGE_WEIGHT"].lower():
                g *= 1000
        except (KeyError, ValueError, IndexError):
            return None
        lados = [lados[0] + d[0], max(lados[1], d[1]), max(lados[2], d[2])]
        peso += g
    return "x".join(str(max(1, round(v))) for v in lados) + f",{round(peso)}"
