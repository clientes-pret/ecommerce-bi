// usuarios-api — la plataforma Usuarios y accesos (reposicion/dashboard/usuarios/).
//
// Quién: usuario del panel con rol dueño o admin (se valida acá en cada pedido; la función no usa verify_jwt para
// poder contestar el preflight del navegador). Las reglas de quién puede dar o quitar qué están en logic.ts.
//
//   POST {accion: "listar"}                                     → usuarios, su acceso y las cuentas de revendedores
//   POST {accion: "autorizar", email, tipo, nombre?, rol?, revendedor_id?}
//   POST {accion: "rol", id, rol}                               → cambia el rol de alguien del equipo
//   POST {accion: "ventas", id, ver}                            → da o saca "ver ventas de revendedores" (solo lectura)
//   POST {accion: "panel", id, panel, dar}                      → suma o saca un panel entero (ver PANELES)
//   POST {accion: "quitar", id}                                 → le saca todo acceso y bloquea el usuario
//
// El usuario nunca se borra (lo que cargó queda a su nombre): quitar = sin rol ni cuenta, y bloqueado.
// Al autorizar se pone una contraseña al azar que nadie conoce: se entra con Google.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { ADMINISTRAN, armarLista, conPermiso, type Fila, PERMISO_VENTAS, permisosDe, puedeTocar, type Quien, validarAlta, validarPanel, validarRol, validarVentas, yaTieneAcceso, type UsuarioAuth } from "./logic.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function ok(r: { data: unknown; error: { message: string } | null }): any {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

async function quienLlama(req: Request): Promise<Quien | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "").trim();
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return null;
  const p = ok(await db.from("cc_perfiles").select("rol").eq("id", data.user.id).maybeSingle()) as { rol: string } | null;
  return p && ADMINISTRAN.includes(p.rol) ? { id: data.user.id, rol: p.rol } : null;
}

async function leer() {
  const usuarios: UsuarioAuth[] = [];
  for (let page = 1; page <= 50; page++) {
    const d = ok(await db.auth.admin.listUsers({ page, perPage: 200 })) as { users: UsuarioAuth[] };
    usuarios.push(...d.users);
    if (d.users.length < 200) break;
  }
  const [perfiles, vinculos, revendedores] = await Promise.all([
    db.from("cc_perfiles").select("id,nombre,rol").order("id").then(ok),
    db.from("rev_usuarios").select("user_id,revendedor_id").order("user_id").then(ok),
    db.from("rev_revendedores").select("id,nickname").order("id").then(ok),
  ]) as [any[], any[], any[]];
  return { usuarios, revendedores, filas: armarLista(usuarios, perfiles, vinculos, revendedores) };
}

const claveAlAzar = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

async function autorizar(quien: Quien, b: Record<string, unknown>) {
  const { usuarios, revendedores, filas } = await leer();
  const alta = validarAlta(quien, b, revendedores);
  const existente = usuarios.find((u) => (u.email ?? "").toLowerCase() === alta.email);
  let id: string;
  if (existente) {
    const aviso = yaTieneAcceso(filas.find((f) => f.id === existente.id)!);
    if (aviso) throw new Error(aviso);
    // Un usuario sin acceso puede haberse registrado solo, con una contraseña elegida por cualquiera: se reemplaza.
    ok(await db.auth.admin.updateUserById(existente.id, { password: claveAlAzar(), email_confirm: true, ban_duration: "none", app_metadata: { permisos: [] } }));
    id = existente.id;
  } else {
    const d = ok(await db.auth.admin.createUser({ email: alta.email, password: claveAlAzar(), email_confirm: true })) as { user: { id: string } };
    id = d.user.id;
  }
  if (alta.tipo === "equipo") ok(await db.from("cc_perfiles").insert({ id, nombre: alta.nombre, rol: alta.rol }));
  else ok(await db.from("rev_usuarios").insert({ user_id: id, revendedor_id: alta.revendedor_id }));
  console.log(`acceso dado: ${id} (${alta.tipo}) por ${quien.id}`);
}

async function destino(quien: Quien, id: unknown): Promise<Fila> {
  const f = (await leer()).filas.find((x) => x.id === String(id));
  if (!f) throw new Error("Ese usuario ya no existe. Recargá la página.");
  puedeTocar(quien, f);
  return f;
}

async function cambiarRol(quien: Quien, b: Record<string, unknown>) {
  const f = await destino(quien, b.id);
  if (f.tipo !== "equipo") throw new Error("Solo se cambia el rol de alguien del equipo.");
  const rol = validarRol(quien, b.rol);
  ok(await db.from("cc_perfiles").update({ rol }).eq("id", f.id));
  console.log(`rol cambiado: ${f.id} ${f.rol} → ${rol} por ${quien.id}`);
}

async function darVentas(quien: Quien, b: Record<string, unknown>) {
  const f = await destino(quien, b.id);
  const ver = validarVentas(quien, f, b.ver);
  const d = ok(await db.auth.admin.getUserById(f.id)) as { user: UsuarioAuth };
  ok(await db.auth.admin.updateUserById(f.id, { app_metadata: { permisos: conPermiso(permisosDe(d.user.app_metadata), PERMISO_VENTAS, ver) } }));
  console.log(`ventas de revendedores ${ver ? "dado" : "sacado"}: ${f.id} por ${quien.id}`);
}

async function darPanel(quien: Quien, b: Record<string, unknown>) {
  const f = await destino(quien, b.id);
  const { panel, dar } = validarPanel(quien, f, b.panel, b.dar);
  const d = ok(await db.auth.admin.getUserById(f.id)) as { user: UsuarioAuth };
  ok(await db.auth.admin.updateUserById(f.id, { app_metadata: { permisos: conPermiso(permisosDe(d.user.app_metadata), panel, dar) } }));
  console.log(`${panel} ${dar ? "dado" : "sacado"}: ${f.id} por ${quien.id}`);
}

async function quitar(quien: Quien, b: Record<string, unknown>) {
  const f = await destino(quien, b.id);
  // Primero el rol y la cuenta (corta el acceso en el momento) y después el bloqueo (no puede volver a ingresar).
  ok(await db.from("cc_perfiles").delete().eq("id", f.id));
  ok(await db.from("rev_usuarios").delete().eq("user_id", f.id));
  ok(await db.auth.admin.updateUserById(f.id, { ban_duration: "876000h", app_metadata: { permisos: [] } }));
  console.log(`acceso quitado: ${f.id} por ${quien.id}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  try {
    const quien = await quienLlama(req);
    if (!quien) return json({ error: "Solo dueño o administrador." }, 403);
    const b = await req.json().catch(() => ({}));
    const acciones: Record<string, (q: Quien, b: Record<string, unknown>) => Promise<void>> = { autorizar, rol: cambiarRol, ventas: darVentas, panel: darPanel, quitar };
    if (b.accion !== "listar") {
      if (!Object.hasOwn(acciones, b.accion)) return json({ error: "Acción desconocida." }, 400);
      await acciones[b.accion](quien, b);
    }
    const { filas, revendedores } = await leer();
    return json({ yo: quien, usuarios: filas, revendedores });
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 400);
  }
});
