// logistica-choferes — alta y manejo de los choferes desde el panel (reposicion/dashboard/logistica/choferes.html).
// No hay registro propio. Un chofer NO tiene perfil del panel (cc_perfiles): solo ve lo suyo de logística.
//
// Quién: usuario del panel dueño o administrador (se valida acá en cada pedido).
//   POST {accion: "crear", usuario, nombre, clave}
//   POST {accion: "clave", id, clave}
//   POST {accion: "activo", id, activo}
//   POST {accion: "editar", id, nombre, meta_diaria, meta_mensual}
// deno-lint-ignore-file no-explicit-any
import { tieneSistema } from "../_shared/acceso.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { emailDe, validarClave, validarNombre, validarUsuario } from "./logic.ts";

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

async function esAdmin(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "").trim();
  if (!token) return false;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return false;
  const p = ok(await db.from("cc_perfiles").select("rol,sistemas").eq("id", data.user.id).maybeSingle()) as { rol: string; sistemas: string[] } | null;
  return tieneSistema(p, "logistica");
}

async function chofer(id: unknown) {
  const c = ok(await db.from("logistica_choferes").select("id,user_id,nombre").eq("id", Number(id)).maybeSingle());
  if (!c?.user_id) throw new Error("Ese chofer ya no existe. Recargá la página.");
  return c;
}

const meta = (v: unknown) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error("La meta tiene que ser un número mayor que cero.");
  return n;
};

const acciones: Record<string, (b: Record<string, unknown>) => Promise<void>> = {
  async crear(b) {
    const usuario = validarUsuario(b.usuario), nombre = validarNombre(b.nombre), clave = validarClave(b.clave);
    if (ok(await db.from("logistica_choferes").select("id").eq("usuario", usuario).maybeSingle())) throw new Error("Ya hay un chofer con ese usuario.");
    const r = ok(await db.auth.admin.createUser({ email: emailDe(usuario), password: clave, email_confirm: true })) as { user: { id: string } };
    const alta = await db.from("logistica_choferes").insert({ user_id: r.user.id, usuario, nombre });
    if (alta.error) {
      await db.auth.admin.deleteUser(r.user.id); // recién creado y sin nada cargado
      throw new Error(alta.error.message);
    }
  },
  async clave(b) {
    const c = await chofer(b.id);
    ok(await db.auth.admin.updateUserById(c.user_id, { password: validarClave(b.clave) }));
  },
  async activo(b) {
    const c = await chofer(b.id), activo = b.activo === true;
    // Primero la ficha (corta el acceso a los datos en el momento) y después el ingreso.
    ok(await db.from("logistica_choferes").update({ activo }).eq("id", c.id));
    ok(await db.auth.admin.updateUserById(c.user_id, { ban_duration: activo ? "none" : "876000h" }));
  },
  async editar(b) {
    const c = await chofer(b.id);
    ok(await db.from("logistica_choferes").update({ nombre: validarNombre(b.nombre), meta_diaria: meta(b.meta_diaria), meta_mensual: meta(b.meta_mensual) }).eq("id", c.id));
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  try {
    if (!(await esAdmin(req))) return json({ error: "Solo dueño o administrador." }, 403);
    const b = await req.json().catch(() => ({}));
    if (!Object.hasOwn(acciones, b.accion)) return json({ error: "Acción desconocida." }, 400);
    await acciones[b.accion](b);
    return json({ ok: true });
  } catch (e) {
    console.error("logistica-choferes:", (e as Error).message);
    return json({ error: (e as Error).message }, 400);
  }
});
