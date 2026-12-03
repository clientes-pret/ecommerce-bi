import { assertEquals } from "jsr:@std/assert@1";
import { type FilaEstado, resumirVinculacion } from "./estado.ts";

const ahora = new Date("2026-12-03T20:00:00Z");
const revs = [{ id: 4, nickname: "A" }, { id: 7, nickname: "B" }];
const fila = (id: number, at: string, ok = true): FilaEstado => ({
  clave: `vinculacion:${id}`, ultimo_at: at, resultado: ok ? "ok" : "con_fallas",
  detalle: { catalogo: 10, segundos: id, resultado: { revendedor: String(id), ok } },
});

Deno.test("todos al día: ok, con la fecha del más atrasado", () => {
  const r = resumirVinculacion(revs, [fila(4, "2026-12-03T19:09:00Z"), fila(7, "2026-12-03T19:08:00Z")], ahora, null);
  assertEquals([r.resultado, r.ultimo_at, r.detalle.fallas, r.detalle.segundos], ["ok", "2026-12-03T19:08:00Z", 0, 7]);
});

Deno.test("uno que dejó de terminar se marca aunque su último resultado haya sido bueno", () => {
  const r = resumirVinculacion(revs, [fila(4, "2026-12-03T19:09:00Z"), fila(7, "2026-12-01T08:09:00Z")], ahora, null);
  assertEquals([r.resultado, r.ultimo_at], ["con_fallas", "2026-12-01T08:09:00Z"]);
  assertEquals(r.detalle.resultados[1].motivo, "no termina una corrida hace 59 horas");
});

Deno.test("sin ninguna corrida terminada conserva la fecha anterior y avisa", () => {
  const r = resumirVinculacion(revs, [], ahora, "2026-12-01T08:09:57Z");
  assertEquals([r.resultado, r.ultimo_at, r.detalle.fallas], ["con_fallas", "2026-12-01T08:09:57Z", 2]);
});

Deno.test("un revendedor que ya no está activo no cuenta", () => {
  const r = resumirVinculacion([revs[0]], [fila(4, "2026-12-03T19:09:00Z"), fila(7, "2026-11-01T00:00:00Z", false)], ahora, null);
  assertEquals([r.resultado, r.detalle.revendedores], ["ok", 1]);
});
