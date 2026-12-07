import { armarLista, conPermiso, emailValido, puedeTocar, validarAlta, validarPanel, validarRol, validarVentas, yaTieneAcceso } from "./logic.ts";

function igual(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}
function falla(f: () => unknown, parte: string) {
  try { f(); } catch (e) {
    if ((e as Error).message.includes(parte)) return;
    throw new Error(`falló con otro mensaje: ${(e as Error).message}`);
  }
  throw new Error(`no falló (esperaba «${parte}»)`);
}

const REVS = [{ id: 4, nickname: "TIENDA" }];
const dueno = { id: "d", rol: "dueno" }, admin = { id: "a", rol: "admin" };
const lista = armarLista(
  [
    { id: "d", email: "dueno@x.com", app_metadata: { providers: ["email", "google"] } },
    { id: "r", email: "tienda@usuarios.revendedores.pretahome.com.ar" },
    { id: "s", email: "suelto@x.com" },
  ],
  [{ id: "d", nombre: "D", rol: "dueno" }],
  [{ user_id: "r", revendedor_id: 4 }],
  REVS,
);

Deno.test("lista: tipo, usuario sin email y Google", () => {
  igual(lista.map((f) => [f.usuario, f.tipo, f.google]), [["dueno@x.com", "equipo", true], ["tienda", "revendedor", false], ["suelto@x.com", "sin_acceso", false]]);
  igual(lista[1].cuenta, "TIENDA");
});

Deno.test("email", () => {
  igual(emailValido("  Ana@Gmail.com "), "ana@gmail.com");
  falla(() => emailValido("ana"), "email completo");
  falla(() => emailValido("a b@x.com"), "email completo");
  falla(() => emailValido("x@usuarios.revendedores.pretahome.com.ar"), "sin email");
});

Deno.test("alta de equipo y de revendedor", () => {
  igual(validarAlta(admin, { email: "a@x.com", tipo: "equipo", nombre: " Ana ", rol: "marketing" }, REVS), { email: "a@x.com", tipo: "equipo", nombre: "Ana", rol: "marketing" });
  igual(validarAlta(admin, { email: "a@x.com", tipo: "revendedor", revendedor_id: "4" }, REVS), { email: "a@x.com", tipo: "revendedor", revendedor_id: 4 });
  falla(() => validarAlta(admin, { email: "a@x.com", tipo: "revendedor", revendedor_id: 9 }, REVS), "cuenta del revendedor");
  falla(() => validarAlta(admin, { email: "a@x.com", tipo: "equipo", nombre: "", rol: "admin" }, REVS), "nombre");
  falla(() => validarAlta(admin, { email: "a@x.com", tipo: "otro" }, REVS), "equipo o un revendedor");
});

Deno.test("roles y frenos", () => {
  falla(() => validarRol(admin, "dueno"), "Solo un dueño");
  igual(validarRol(dueno, "dueno"), "dueno");
  falla(() => validarRol(dueno, "jefe"), "Elegí un rol");
  falla(() => puedeTocar(dueno, lista[0]), "tu propio acceso");
  falla(() => puedeTocar(admin, lista[0]), "otro dueño");
  puedeTocar(admin, lista[1]);
});

Deno.test("no se autoriza dos veces", () => {
  if (!yaTieneAcceso(lista[0]) || !yaTieneAcceso(lista[1])) throw new Error("debería avisar");
  igual(yaTieneAcceso(lista[2]), null);
});

Deno.test("permiso de ver ventas de revendedores", () => {
  const [dep, adm] = armarLista(
    [{ id: "m", email: "m@x.com", app_metadata: { permisos: ["rev_ventas"] } }, { id: "z", email: "z@x.com" }],
    [{ id: "m", nombre: "M", rol: "deposito" }, { id: "z", nombre: "Z", rol: "admin" }], [], REVS,
  );
  igual([dep.ve_ventas, adm.ve_ventas, lista[2].ve_ventas], [true, false, false]);
  igual(validarVentas(admin, dep, false), false);
  falla(() => validarVentas(dueno, adm, true), "por su rol");
  falla(() => validarVentas(admin, lista[1], true), "alguien del equipo");
  falla(() => validarVentas(admin, dep, "si"), "Falta decir");
  falla(() => validarVentas({ id: "m", rol: "admin" }, dep, true), "tu propio acceso");
  igual(conPermiso(["otro"], "rev_ventas", true), ["otro", "rev_ventas"]);
  igual(conPermiso(["rev_ventas", "otro"], "rev_ventas", false), ["otro"]);
});

Deno.test("los choferes de Logística no aparecen ni se pueden autorizar acá", () => {
  igual(armarLista([{ id: "c", email: "mauro@choferes.pretahome.invalid" }], [], [], []), []);
  falla(() => emailValido("mauro@choferes.pretahome.invalid"), "chofer");
});

Deno.test("paneles extra: solo equipo sin rol total, y solo los que existen", () => {
  const [dep, adm] = armarLista(
    [{ id: "m", email: "m@x.com", app_metadata: { permisos: ["panel_revendedores", "rev_ventas", "panel_inventado"] } }, { id: "a2", email: "a@x.com" }],
    [{ id: "m", nombre: "M", rol: "deposito" }, { id: "a2", nombre: "A", rol: "admin" }],
    [],
    [],
  );
  igual(dep.paneles, ["panel_revendedores"]);
  igual(validarPanel(admin, dep, "panel_revendedores", false), { panel: "panel_revendedores", dar: false });
  falla(() => validarPanel(admin, dep, "panel_usuarios", true), "no se puede dar");
  falla(() => validarPanel(admin, adm, "panel_revendedores", true), "por su rol");
  falla(() => validarPanel(admin, lista[1], "panel_revendedores", true), "alguien del equipo");
  falla(() => validarPanel({ id: "m", rol: "admin" }, dep, "panel_revendedores", true), "tu propio acceso");
});
