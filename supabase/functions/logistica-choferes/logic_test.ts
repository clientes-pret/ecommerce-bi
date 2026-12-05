// deno test supabase/functions/logistica-choferes/logic_test.ts
import { emailDe, validarClave, validarNombre, validarUsuario } from "./logic.ts";

function igual(a: unknown, b: unknown) {
  if (a !== b) throw new Error(`${a} ≠ ${b}`);
}
function falla(f: () => unknown) {
  try { f(); } catch { return; }
  throw new Error("tenía que fallar");
}

Deno.test("usuario, clave y nombre", () => {
  igual(validarUsuario(" Mauro.G "), "mauro.g");
  igual(emailDe("mauro.g"), "mauro.g@choferes.pretahome.invalid");
  for (const u of ["ab", "con espacio", "ñandú", "a@b.com"]) falla(() => validarUsuario(u));
  igual(validarClave("12345678"), "12345678");
  falla(() => validarClave("corta"));
  igual(validarNombre("  Mauro   Gómez "), "Mauro Gómez");
  falla(() => validarNombre(" "));
});
