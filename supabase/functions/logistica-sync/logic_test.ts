// deno test supabase/functions/logistica-sync/logic_test.ts   (datos inventados)
import {
  type Ambito, ambitoDe, candidatoML, candidatoTN, coordsDeGeoref, cp4, dniDeFacturacion, incluirTNPorDefecto, presencia, reconciliar,
  seReparte, telefonoUtil, urlGeoref, zonaDe,
} from "./logic.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}
const GBA: [number, number][] = [[1600, 1899]];

const ordenTN = (extra: Record<string, unknown> = {}) => ({
  id: 99, number: 1234, status: "open", payment_status: "paid", contact_identification: "30111222", contact_phone: "+5491122223333",
  shipping_address: { name: "Ana Prueba", address: "Calle Falsa", number: "123", floor: "2 B", locality: "Palermo", city: "Capital Federal", province: "Capital Federal", zipcode: "C1425ABC" },
  fulfillments: [{ status: "PACKED", shipping: { option: { name: "Envío en el día - CABA" } } }],
  ...extra,
});

Deno.test("Tiendanube: pedido empaquetado", () => {
  const c = candidatoTN("pret", ordenTN(), GBA)!;
  igual([c.codigo, c.orden, c.ambito, c.barrio, c.cp], ["tn|pret|1234", "1234", "caba", "Palermo", "1425"]);
  igual([c.datos.direccion, c.datos.indicaciones, c.datos.dni, c.datos.lat], ["Calle Falsa 123", "2 B", "30111222", null]);
});

Deno.test("Tiendanube: lo que no es un paquete a repartir", () => {
  igual(candidatoTN("pret", ordenTN({ fulfillments: [{ status: "UNPACKED", shipping: { option: { name: "x" } } }] }), GBA), null);
  igual(candidatoTN("pret", ordenTN({ status: "cancelled" }), GBA), null);
  igual(candidatoTN("pret", ordenTN({ payment_status: "pending" }), GBA), null);
  igual(candidatoTN("pret", ordenTN({ fulfillments: [{ status: "PACKED", shipping: { option: { name: "Local" }, extras: { shippable: false } } }] }), GBA), null);
});

Deno.test("Tiendanube: en CABA sin barrio no se inventa uno", () => {
  const o = ordenTN();
  (o.shipping_address as Record<string, unknown>).locality = null;
  igual(candidatoTN("pret", o, GBA)!.barrio, null);
});

const envio = (extra: Record<string, unknown> = {}) => ({
  id: 44000000001, status: "ready_to_ship", substatus: "printed", logistic_type: "self_service",
  receiver_address: { receiver_name: "Juan Prueba", receiver_phone: "XXXXXXX", address_line: "Otra 456", zip_code: "1686", city: { name: "Hurlingham" }, state: { id: "AR-B" }, neighborhood: { name: "" }, latitude: -34.59, longitude: -58.63 },
  ...extra,
});

Deno.test("Mercado Libre: Flex con la etiqueta impresa", () => {
  const c = candidatoML("lavan", [{ id: 2000001, pack_id: 2000009 }], envio(), ["printed"], GBA)!;
  igual([c.codigo, c.orden, c.ambito, c.barrio, c.tipo.clave], ["ml|44000000001", "2000009", "gba", "Hurlingham", "self_service"]);
  igual([c.datos.telefono, c.datos.geo_fuente, c.datos.lat], [null, "mercadolibre", -34.59]);
});

Deno.test("Mercado Libre: sin imprimir, Full o ya en camino no entran", () => {
  for (const x of [{ substatus: "ready_to_print" }, { logistic_type: "fulfillment" }, { status: "shipped" }]) {
    igual(candidatoML("pret", [{ id: 1 }], envio(x), ["printed"], GBA), null);
  }
});

Deno.test("ámbito, código postal y teléfono", () => {
  igual(cp4("C1425ABC"), "1425");
  igual(ambitoDe("AR-C", "1425", GBA), "caba");
  igual(ambitoDe("Gran Buenos Aires", null, GBA), "gba");
  igual(ambitoDe("Buenos Aires", "1888", GBA), "gba");
  igual(ambitoDe("Buenos Aires", "7600", GBA), "fuera");
  igual(ambitoDe("Córdoba", "1700", GBA), "fuera");
  igual(ambitoDe("Buenos Aires", null, GBA), "desconocido");
  igual(telefonoUtil("XXXXXXX"), null);
  igual(telefonoUtil("11 2222-3333"), "11 2222-3333");
});

Deno.test("zona: manda el nombre sobre el código postal", () => {
  const l = [{ zona_id: 1, cp: "1425", nombre: null }, { zona_id: 2, cp: null, nombre: "villa crespo" }];
  igual([zonaDe("Villa Crespó", "1425", l), zonaDe(null, "1425", l), zonaDe("Otro", "9999", l)], [2, 1, null]);
});

Deno.test("tipos de envío de Tiendanube", () => {
  for (const n of ["Envío en el día - GBA 1", "Envío en el día - Gratis", "Envio Express 24/48 hs. CABA"]) igual(incluirTNPorDefecto(n), true);
  for (const n of ["Envío Nube - Entrega rápida a domicilio", "Envío Nube - Correo Argentino Clásico a sucursal", "Retiro en el local"]) igual(incluirTNPorDefecto(n), false);
});

Deno.test("documento de facturación y Georef", () => {
  igual(dniDeFacturacion({ billing_info: { doc_number: "123" } }), "123");
  igual(dniDeFacturacion({ billing_info: { additional_info: [{ type: "DOC_NUMBER", value: "456" }] } }), "456");
  igual(dniDeFacturacion({ buyer: { billing_info: { identification: { number: "789" } } } }), "789");
  igual(dniDeFacturacion(null), null);
  const u = new URL(urlGeoref("Calle 1", "Hurlingham", "gba")!);
  igual([u.searchParams.get("provincia"), u.searchParams.get("localidad_censal")], ["06", "Hurlingham"]);
  igual(urlGeoref("Calle 1", null, "fuera"), null);
  igual(coordsDeGeoref({ direcciones: [{ ubicacion: { lat: -34.6, lon: -58.4 } }] }), { lat: -34.6, lng: -58.4 });
  igual(coordsDeGeoref({ direcciones: [] }), null);
});

Deno.test("reconciliar: no cierra lo que no se pudo leer ni lo asignado", () => {
  const p = (id: number, canal: "ml" | "tn", externo_id: string, estado: string) => ({ id, canal, marca: "pret" as const, externo_id, estado });
  const r = reconciliar(
    [p(1, "ml", "a", "listo"), p(2, "tn", "b", "listo"), p(3, "ml", "c", "fuera"), p(4, "ml", "d", "asignado")],
    new Set(["ml|pret|c"]), new Set(["ml|pret"]),
  );
  igual(r, { cerrar: [1], reabrir: [3] });
});

Deno.test("diagnóstico: solo cantidades", () => {
  const r = presencia([candidatoTN("pret", ordenTN(), GBA)!]);
  igual([r.total, r.dni, r.coordenadas, r.ambito], [1, 1, 0, { caba: 1 }]);
  igual(JSON.stringify(r).includes("Ana"), false);
});

Deno.test("dónde repartimos: arrancando por CABA, GBA queda afuera y lo no identificado se revisa", () => {
  const soloCaba = ["caba"];
  igual(["caba", "gba", "fuera", "desconocido"].map((a) => seReparte(a as Ambito, soloCaba)), [true, false, false, true]);
  igual(["gba", "fuera"].map((a) => seReparte(a as Ambito, ["caba", "gba"])), [true, false]);
});
