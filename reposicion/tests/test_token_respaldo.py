"""python3 -m reposicion.tests.test_token_respaldo — permiso de Mercado Libre de respaldo y scorecard sin respuesta."""
from datetime import date, datetime, timedelta, timezone

from reposicion import core, db, scorecard_ml_sync as sc

CFG = {"label": "Lavan", "user_id": "9", "client_id": "viejo", "client_secret": "s", "refresh_token": "TG-v", "access_token": "vencido"}


class R:
    def __init__(self, status, cuerpo):
        self.status_code, self._c = status, cuerpo

    def json(self):
        return self._c


def caso(minutos, app_ok=True, propio_ok=False, fila=True, renovado_por_otro=False):
    core._ml_tokens.clear()
    guardado, lecturas = [], []

    def en(m):
        return (datetime.now(timezone.utc) + timedelta(minutes=m)).isoformat()

    def post(url, data, timeout):
        ok = propio_ok if data["client_id"] == "viejo" else app_ok
        nombre = "propio" if data["client_id"] == "viejo" else "renovado"
        return R(200, {"access_token": nombre, "refresh_token": "TG-n", "expires_in": 21600}) if ok else R(400, {"error": "invalid_grant"})

    def leer(config, tabla, params):
        assert params["ml_user_id"] == "eq.9"
        lecturas.append(1)
        if not fila:
            return None
        if renovado_por_otro and len(lecturas) > 1:
            return {"id": 12, "access_token": "de-otro", "refresh_token": "x", "token_expires_at": en(300)}
        return {"id": 12, "access_token": "base", "refresh_token": "TG-b", "token_expires_at": en(minutos)}

    core.requests.post, db.select_una = post, leer
    db.load_config = lambda: {"channels": {"ml_pret": {"client_id": "app", "client_secret": "s"}}}
    db.patch = lambda c, t, p, b: guardado.append((p, b))
    return core.ml_ensure_token("ml_lavan", dict(CFG)), guardado


assert core._motivo_oauth(R(400, {"error": "invalid_grant"})) == "invalid_grant"
assert caso(200, propio_ok=True) == ("propio", [])
assert caso(200) == ("base", [])
tok, g = caso(-5)
assert tok == "renovado" and g[0][0] == {"id": "eq.12"} and g[0][1]["refresh_token"] == "TG-n"
assert caso(-5, app_ok=False)[0] == "vencido"
assert caso(-5, app_ok=False, renovado_por_otro=True)[0] == "de-otro"
assert caso(200, fila=False)[0] == "vencido"

# Sin respuesta de Mercado Libre: error, nunca días en $0. Una respuesta vacía sí es "sin ventas".
core.ml_ensure_token = lambda k, c: "t"
core.ml_get = lambda *a, **k: None
try:
    sc.traer_ordenes("ml_lavan", CFG, date(2026, 12, 22), date(2026, 12, 23))
    raise SystemExit("tenía que fallar")
except RuntimeError:
    pass
core.ml_get = lambda *a, **k: {"results": [], "paging": {"total": 0}}
assert sc.traer_ordenes("ml_lavan", CFG, date(2026, 12, 22), date(2026, 12, 23)) == []
print("ok")
