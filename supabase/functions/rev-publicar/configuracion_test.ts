import { assert, assertEquals } from "jsr:@std/assert@1";
import { agregarEmpresa, combinarFotos, medidasImagen, validarDescripcionEmpresa, validarFoto } from "./configuracion.ts";

const err = (v: unknown) => { const r = validarDescripcionEmpresa(v); return r.ok ? null : r.error; };

Deno.test("descripción de la empresa: texto plano, sin contacto", () => {
  const ok = validarDescripcionEmpresa("SOMOS UNA MARCA CONFIABLE.\r\n\r\n\r\n\r\nRealizamos factura A y B.  ");
  assert(ok.ok && ok.valor === "SOMOS UNA MARCA CONFIABLE.\n\nRealizamos factura A y B.");
  assertEquals(validarDescripcionEmpresa("   "), { ok: true, valor: null });
  assertEquals(validarDescripcionEmpresa(null), { ok: true, valor: null });
  for (const malo of ["Visitá www.mitienda.com.ar", "Entrá a https://mitienda.com", "mitienda.com.ar", "Escribinos a ventas@mitienda.com", "Seguinos en @mitienda_ok", "Consultas por WhatsApp", "Instagram: mitienda", "Llamá al 11 4567-8901", "Tel +54 9 11 5555 1234", "<b>Hola</b>"]) {
    assert(err(malo), malo);
  }
  assert(!err("Local en CABA. Envíos a todo el país. 12 cuotas. Factura A y B."));
  assert(!err("Garantía de 30 días. Hacemos 2 envíos por día."));
  assert(err("x".repeat(3001))?.includes("3001"));
});

const jpeg = (ancho: number, alto: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, alto >> 8, alto & 255, ancho >> 8, ancho & 255, 1, 1, 0x11, 0, 0xff, 0xd9]);
const png = (ancho: number, alto: number) => {
  const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer); v.setUint32(16, ancho); v.setUint32(20, alto); return b;
};

Deno.test("fotos finales: JPG o PNG de al menos 500 px", () => {
  assertEquals(medidasImagen(jpeg(1200, 800)), { tipo: "image/jpeg", ancho: 1200, alto: 800 });
  assertEquals(medidasImagen(png(640, 640)), { tipo: "image/png", ancho: 640, alto: 640 });
  assertEquals(medidasImagen(Uint8Array.from([1, 2, 3, 4, 5])), null);
  assertEquals(validarFoto(jpeg(1000, 1000)), { ok: true, valor: { tipo: "image/jpeg", ext: "jpg" } });
  assertEquals(validarFoto(png(500, 900)), { ok: true, valor: { tipo: "image/png", ext: "png" } });
  const chica = validarFoto(jpeg(400, 900)); assert(!chica.ok && chica.error.includes("400×900"));
  assert(!validarFoto(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0, 0, 0, 0, 0])).ok); // GIF
  assert(!validarFoto(new Uint8Array(0)).ok);
  assert(!validarFoto(new Uint8Array(5 * 1024 * 1024 + 1)).ok);
});

Deno.test("fotos de la publicación: las del producto y al final las del revendedor, máximo 10", () => {
  const p = Array.from({ length: 10 }, (_, i) => `p${i}`);
  assertEquals(combinarFotos(["a", "b"], ["x", "y"]), ["a", "b", "x", "y"]);
  assertEquals(combinarFotos(p, ["x", "y"]), [...p.slice(0, 8), "x", "y"]);
  assertEquals(combinarFotos(p, ["x"]), [...p.slice(0, 9), "x"]);
  assertEquals(combinarFotos(p, []), p);
  assertEquals(combinarFotos(["a"], ["x", "x", "", "z"]), ["a", "x", "z"]); // sin repetidas ni vacías, hasta dos
});

Deno.test("descripción: la de la empresa va después, con un renglón en blanco", () => {
  assertEquals(agregarEmpresa("Sábanas.\nMedidas: 1,40.", "Somos Casa Nube."), "Sábanas.\nMedidas: 1,40.\n\nSomos Casa Nube.");
  assertEquals(agregarEmpresa("Sábanas.", null), "Sábanas.");
  assertEquals(agregarEmpresa(null, "Somos Casa Nube."), "Somos Casa Nube.");
  assertEquals(agregarEmpresa(null, null), null);
  const larga = agregarEmpresa("x".repeat(60000), "Somos Casa Nube.", 50000)!;
  assertEquals(larga.length, 50000);
  assert(larga.endsWith("\n\nSomos Casa Nube."));
});
