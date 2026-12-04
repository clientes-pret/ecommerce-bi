"""Full cada hora.  Correr:  python3 -m reposicion.tests.test_full_vivo"""
from reposicion.jobs import full_stock as f


def test_lo_que_desaparece_queda_en_cero():
    filas = f.filas_a_guardar({"A": {"full_pret": 3, "full_lavan": 0}}, {"A", "B"}, "t")
    assert [(r["sku"], r["full_pret"]) for r in filas] == [("A", 3), ("B", 0)]


def test_lectura_incompleta_no_se_guarda():
    full = {str(i): {"full_pret": 1, "full_lavan": 0} for i in range(500)}
    assert not f.lectura_completa(full, 800)
    assert f.lectura_completa(full, 600)


if __name__ == "__main__":
    for nombre, fn in list(globals().items()):
        if nombre.startswith("test_"):
            fn()
            print("ok", nombre)
