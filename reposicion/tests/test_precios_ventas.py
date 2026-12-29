"""python3 -m reposicion.tests.test_precios_ventas"""
from reposicion import core, ventas_sync


def test_tn_reparte_descuentos_sin_envio():
    o = {"id": 1, "created_at": "2026-12-01T10:00:00+0000", "subtotal": "263500.00", "discount": "88272.50", "discount_gateway": "75097.50",
         "total": "180000", "products": [{"sku": "A", "price": "200000", "quantity": 1}, {"sku": "B", "price": "31750", "quantity": "2"}]}
    a, b = core.tn_orders_to_lines([o])
    assert abs(a["precio_unit"] + 2 * b["precio_unit"] - 175227.5) < 0.1
    assert a["pago"] == "transferencia" and a["comision_unit"] is None


def test_tn_sin_descuento():
    o = {"id": 1, "created_at": "2026-12-01T10:00:00+0000", "subtotal": "100", "discount": "0.00", "discount_gateway": "0.00",
         "products": [{"sku": "A", "price": "100", "quantity": 1}]}
    l = core.tn_orders_to_lines([o])[0]
    assert l["precio_unit"] == 100 and l["pago"] == "tarjeta"


def test_ml_precio_y_comision():
    o = {"id": 9, "date_created": "2026-12-01T10:00:00.000-04:00",
         "order_items": [{"item": {"id": "MLA1", "seller_sku": "X"}, "quantity": 3, "unit_price": 1000, "sale_fee": 250}]}
    l = core.ml_orders_to_lines([o])[0]
    assert (l["precio_unit"], l["comision_unit"], l["cantidad"], l["envio_id"]) == (1000, 250, 3, None)
    assert core.ml_orders_to_lines([{**o, "shipping": {"id": 77}}])[0]["envio_id"] == "77"


def test_costo_envio_del_vendedor():
    c = ventas_sync.costo_envio_vendedor
    assert c({"receiver": {"cost": 500}, "senders": [{"user_id": 1, "cost": 10890, "save": 10890}]}, "1") == 10890
    assert c({"senders": [{"user_id": 1, "cost": 0}]}, 1) == 0
    assert c(None, 1) is None and c({"message": "x"}, 1) is None


def test_repetidas_promedian_precio():
    base = {"order_id": "1", "item_id": "", "sku": "A", "comision_unit": None}
    r = ventas_sync._dedupe_lineas([{**base, "cantidad": 1, "precio_unit": 100}, {**base, "cantidad": 3, "precio_unit": 60}])
    assert len(r) == 1 and r[0]["cantidad"] == 4 and r[0]["precio_unit"] == 70


def test_envio_a_cargo_de_la_tienda_tn():
    e = lambda **o: ventas_sync.envio_a_cargo_tn(o, {"1602": 4500.0})
    assert e(shipping_option="Envío Nube - Correo", shipping_cost_owner="30902.40", shipping_cost_customer="0") == 30902.4
    assert e(shipping_option="Envío Nube - Correo", shipping_cost_owner="9000", shipping_cost_customer="9000") == 0
    assert e(shipping_option="Envío en el día - CABA", shipping_cost_customer="3250") == 0      # cobró más de lo que costó
    assert e(shipping_option="Envío en el día - Gratis", shipping_address={"zipcode": "1602"}) == 4500
    assert e(shipping_option="Envío en el día - Gratis", shipping_address={"zipcode": "9999"}) is None
    assert e(shipping_option="PRET A HOME") == 0


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f(); print("ok", n)
