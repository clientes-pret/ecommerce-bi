// Correr con: deno test supabase/functions/rev-vincular/
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { EN_PARALELO, leerDetalles, type Pedidos, rutaLote } from "./lectura.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `MLA${i}`);
type Resp = { status: number; body: unknown };

function falso(lote: (ids: string[], n: number) => number, una: (id: string, vez: number) => number = () => 200) {
  const registro = { lotes: 0, sueltas: 0, maxALaVez: 0 };
  let abiertas = 0;
  const veces = new Map<string, number>();
  const p: Pedidos = {
    dormir: () => Promise.resolve(),
    get: async <T>(ruta: string) => {
      let r: Resp;
      if (ruta.startsWith("/items/bulk?ids=")) {
        const l = ruta.slice("/items/bulk?ids=".length).split("&")[0].split(",");
        const s = lote(l, ++registro.lotes);
        r = { status: s, body: s === 200 ? l.map((id) => ({ status_code: 200, body: { id } })) : null };
      } else {
        const id = ruta.slice("/items/".length).split("?")[0];
        veces.set(id, (veces.get(id) ?? 0) + 1);
        registro.sueltas++;
        registro.maxALaVez = Math.max(registro.maxALaVez, ++abiertas);
        await new Promise((ok) => setTimeout(ok, 1));
        abiertas--;
        const s = una(id, veces.get(id)!);
        r = { status: s, body: s === 200 ? { id } : null };
      }
      return r as { status: number; body: T | null };
    },
  };
  return { p, registro };
}

Deno.test("si ML acepta de a 20, no se pide nada de a una", async () => {
  const { p, registro } = falso(() => 200);
  assertEquals((await leerDetalles(ids(45), "id", p)).map((i) => i.id), ids(45));
  assertEquals([registro.lotes, registro.sueltas], [3, 0]);
});

Deno.test("si ML rechaza los lotes: deja de intentarlos al tercero y lee de a una, varias a la vez y en orden", async () => {
  const { p, registro } = falso(() => 403);
  assertEquals((await leerDetalles(ids(200), "id", p)).map((i) => i.id), ids(200));
  assertEquals([registro.lotes, registro.sueltas, registro.maxALaVez], [3, 200, EN_PARALELO]);
});

Deno.test("rechazos salteados: se sigue intentando de a 20", async () => {
  const { p, registro } = falso((_, n) => (n % 2 ? 403 : 200));
  assertEquals((await leerDetalles(ids(200), "id", p)).map((i) => i.id), ids(200));
  assertEquals([registro.lotes, registro.sueltas], [10, 100]);
});

Deno.test("una lectura saturada (429) se reintenta", async () => {
  const { p, registro } = falso(() => 403, (id, vez) => (id === "MLA3" && vez === 1 ? 429 : 200));
  assertEquals((await leerDetalles(ids(10), "id", p)).length, 10);
  assertEquals(registro.sueltas, 11);
});

Deno.test("si una publicación no se puede leer, falla todo el revendedor (nunca una lista a medias) y se deja de pedir", async () => {
  const { p, registro } = falso(() => 403, (id) => (id === "MLA2" ? 404 : 200));
  await assertRejects(() => leerDetalles(ids(100), "id", p), Error, "MLA2 -> HTTP 404");
  assertEquals(registro.sueltas < 10, true);
});

Deno.test("un error que no es 403 en el lote corta", async () => {
  await assertRejects(() => leerDetalles(ids(10), "id", falso(() => 401).p), Error, "HTTP 401");
});

Deno.test("pasado el tiempo máximo corta con el motivo", async () => {
  const { p } = falso(() => 403);
  let reloj = 0;
  await assertRejects(() => leerDetalles(ids(100), "id", { ...p, ahora: () => ++reloj }, 20), Error, "no entran en una corrida");
});

Deno.test("los campos de la lectura de a varias van con el prefijo body.", () => {
  assertEquals(rutaLote(["MLA1", "MLA2"], "id,status"), "/items/bulk?ids=MLA1,MLA2&attributes=status_code,body.id,body.status");
});

Deno.test("dentro de un lote, lo que ML contesta con error no se toma como leído", async () => {
  const p: Pedidos = {
    dormir: () => Promise.resolve(),
    get: <T>() => Promise.resolve({ status: 200, body: [{ status_code: 200, body: { id: "MLA0" } }, { status_code: 404, body: { id: "MLA1" } }] as T }),
  };
  assertEquals((await leerDetalles(ids(2), "id", p)).map((i) => i.id), ["MLA0"]);
});
