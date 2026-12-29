"""python3 -m reposicion.tests.test_cashflow_reportes — reportes de MercadoPago que llegan tarde (sin red ni base)."""
from datetime import date, datetime, timedelta, timezone

from reposicion import cashflow_sync as cf, core, db

UTC = timezone.utc
AHORA = datetime.now(UTC)
HOY = cf._hoy()
D = lambda n: HOY - timedelta(days=n)
iso = lambda t: t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
cero = lambda d: datetime.combine(d, datetime.min.time(), cf.AR)


def rep(ini, fin, archivo, creado=None):
    creado = creado or fin + timedelta(hours=2)
    return {"begin_date": iso(ini), "end_date": iso(fin), "file_name": archivo,
            "date_created": creado.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.000-04:00")}


# ── Qué reportes sirven ──
dia, momento = D(5), cero(D(5)) + timedelta(hours=18)
fin = cero(D(1)) + timedelta(hours=9)
elige = lambda *l: [x[1] for x in cf.reportes_tardios(list(l), dia, momento)]
assert elige(rep(cero(D(5)), fin, "ok")) == ["ok"]
assert elige(rep(cero(D(7)), fin, "antes")) == ["antes"]                             # arranca antes: también sirve
assert elige(rep(cero(D(4)), fin, "hueco")) == []                                    # dejaría un día sin cargar
assert elige(rep(cero(D(5)), momento - timedelta(hours=3), "viejo")) == []           # generado antes de lo cargado
assert elige(rep(cero(D(5)) + timedelta(hours=3), fin, "a mitad")) == []             # no arranca a las 00:00
# Como lo anota MercadoPago (29/12/2026): fin = cierre del día, aunque se haya generado antes.
assert elige(rep(cero(D(5)), cero(D(0)) - timedelta(seconds=1), "dia abierto", fin)) == ["dia abierto"]
assert elige({"begin_date": None}, {}, rep(cero(D(5)), fin, None)) == []             # filas raras no rompen
assert elige(rep(cero(D(5)), fin - timedelta(days=1), "b"), rep(cero(D(5)), fin, "a")) == ["a", "b"]


# ── Corrida completa ──
CAB = "DATE;SOURCE_ID;DESCRIPTION;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;GROSS_AMOUNT;BALANCE_AMOUNT;BUSINESS_UNIT"


def csv_(a, dias, cierra=True):
    f, saldo = [CAB, f"{a}T00:00:00.000-03:00;;;0;0;0;100;"], 100
    for d in dias:
        saldo += 10
        t = d.astimezone(cf.AR) if isinstance(d, datetime) else cero(d) + timedelta(hours=20)
        f.append(f"{t.isoformat(timespec='milliseconds')};1;payment;10;0;10;{saldo if cierra else 999};Mercado Libre")
    return "\n".join(f)


class R:
    def __init__(self, cuerpo, status=200):
        self.status_code, self._c, self.text = status, cuerpo, cuerpo if isinstance(cuerpo, str) else ""

    def json(self):
        return self._c


def correr(listas, archivos, desde=None, nuevo=None):
    """listas: lo que devuelve MercadoPago en cada consulta. nuevo: CSV del reporte pedido ahora (None = no llega)."""
    base = {"cf_liberaciones": {}, "pedidos": [], "borrado": []}
    ultimo = [{"fecha": D(5).isoformat(), "hora": iso(momento)}]
    vistas = iter(listas)

    def get(url, headers, timeout):
        return R(next(vistas)) if url.endswith("/list") else R(archivos[url.rsplit("/", 1)[1]])

    def pedir(token, a, b):
        base["pedidos"].append((a, b))
        if nuevo is None:
            raise RuntimeError("no estuvo listo a tiempo")
        return nuevo

    def upsert(c, tabla, filas, clave):
        if tabla == "cf_liberaciones":
            base[tabla].update({f["fecha"]: f["credito"] for f in filas})
        if tabla == "cf_saldos" and filas:
            f = max(filas, key=lambda f: f["fecha"])
            ultimo[0] = {"fecha": f["fecha"], "hora": f["hora"]}

    cf.requests.get, cf._pedir_reporte = get, pedir
    core.ml_ensure_token = lambda k, c: "t"
    core.tnlog = lambda m: None
    db.select_una = lambda c, t, p: ultimo[0]
    db.delete = lambda c, t, r: base["borrado"].append(r["and"])
    db.upsert = upsert
    try:
        cf.sync_reportes({"channels": {"ml_lavan": {"label": "L"}}}, "ml_lavan", desde or D(3), HOY)
        base["error"] = None
    except RuntimeError as e:
        base["error"] = str(e)
    return base


tarde = rep(cero(D(5)), AHORA - timedelta(hours=5), "t.csv", AHORA - timedelta(hours=1))
fin_t = (AHORA - timedelta(hours=5)).astimezone(cf.AR).date()
dias_t = [D(5), D(4), D(3), D(2), AHORA - timedelta(hours=5)]
cuerpo = csv_(D(5), dias_t)

b = correr([[]], {}, nuevo=csv_(D(5), [D(5), D(1)]))                                 # sin tardíos: sigue desde lo último cargado
assert b["pedidos"][0][0] == D(5) and b["error"] is None and len(b["cf_liberaciones"]) == 2

b = correr([[], []], {})                                                             # no llega nada: error y no se borra
assert "no estuvo listo" in b["error"] and b["borrado"] == []

b = correr([[tarde], [tarde]], {"t.csv": cuerpo})                                    # había uno tardío: se carga y no es falla
assert len(b["cf_liberaciones"]) == len(dias_t)
assert b["borrado"][0] == f"(fecha.gte.{D(5)},fecha.lte.{fin_t})"
if HOY.month == D(5).month:
    assert b["error"] is None

b = correr([[], [tarde]], {"t.csv": cuerpo})                                         # llega mientras se esperaba el nuevo
assert len(b["cf_liberaciones"]) == len(dias_t)

b = correr([[tarde], []], {"t.csv": csv_(D(5), dias_t, cierra=False)})               # el saldo no cierra: no se toca nada
assert b["borrado"] == [] and b["error"]

b = correr([[tarde], []], {"t.csv": csv_(D(4), [D(4)])})                             # el archivo no arranca donde dice
assert b["borrado"] == [] and b["error"]

viejo = rep(cero(D(5)), AHORA - timedelta(hours=40), "v.csv", AHORA - timedelta(hours=30))
dias_v = [d for d in (D(5), D(4), D(3)) ]
b = correr([[viejo], []], {"v.csv": csv_(D(5), dias_v)})                             # adelanta, pero quedó viejo: sigue avisando
assert len(b["cf_liberaciones"]) == 3 and b["error"]

b = correr([[tarde], []], {"t.csv": cuerpo}, desde=D(12))                            # carga histórica: lo tardío no tapa la falla
assert b["error"]

b = correr([[tarde], []], {"t.csv": csv_(D(6), [D(6)])})                             # llega menos lejos que lo cargado: no se usa
assert b["borrado"] == [] and b["error"]

print("test_cashflow_reportes: ok")
