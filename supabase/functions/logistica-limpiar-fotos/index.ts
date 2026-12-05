// logistica-limpiar-fotos — borra del Storage las fotos de visitas fallidas que ya cumplieron el plazo de guardado.
// Qué corresponde borrar lo decide la base (logistica_fotos_vencidas); acá solo se sacan los archivos y se anota cuántos.
// Quién: la base (pg_cron) con ?t=<token de Vault>.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  const t = new URL(req.url).searchParams.get("t");
  if (!t) return json({ error: "No autorizado." }, 401);
  const valido = await db.rpc("rev_sync_token_valido", { p: t });
  if (valido.error || valido.data !== true) return json({ error: "No autorizado." }, 401);

  let borradas = 0;
  try {
    // De a tandas, con tope por si algo quedara siempre en la lista.
    for (let tanda = 0; tanda < 10; tanda++) {
      const { data, error } = await db.rpc("logistica_fotos_vencidas");
      if (error) throw new Error(error.message);
      const rutas = (data ?? []) as string[];
      if (!rutas.length) break;
      const quitar = await db.storage.from("logistica-fotos").remove(rutas);
      if (quitar.error) throw new Error(quitar.error.message);
      const anotar = await db.rpc("logistica_fotos_borradas", { p_rutas: rutas });
      if (anotar.error) throw new Error(anotar.error.message);
      borradas += rutas.length;
    }
    return json({ ok: true, fotos: borradas });
  } catch (e) {
    console.error("logistica-limpiar-fotos:", (e as Error).message);
    await db.rpc("logistica_fotos_borradas", { p_rutas: [], p_error: (e as Error).message });
    return json({ error: "No se pudo completar la limpieza." }, 500);
  }
});
