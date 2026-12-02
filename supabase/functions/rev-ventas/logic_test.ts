import { puedeVer, soloRevendedores } from "./logic.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

Deno.test("quién ve las ventas", () => {
  igual(puedeVer("dueno", null), true);
  igual(puedeVer("admin", {}), true);
  igual(puedeVer("deposito", { permisos: ["rev_ventas"] }), true);
  igual(puedeVer("deposito", { providers: ["google"] }), false);
  igual(puedeVer("marketing", { permisos: [] }), false);
  igual(puedeVer("marketing", { permisos: "rev_ventas" }), false);
  igual(puedeVer(null, { permisos: ["rev_ventas"] }), false); // sin rol (revendedor o acceso quitado)
});

Deno.test("las cuentas propias no cuentan, salvo las de solo publicar", () => {
  const revs = [{ ml_user_id: 1 }, { ml_user_id: 2 }, { ml_user_id: 3, solo_publicaciones: true }];
  igual(soloRevendedores(revs, ["1", 3]).map((r) => r.ml_user_id), [2, 3]);
  igual(soloRevendedores(revs, null).length, 3);
});
