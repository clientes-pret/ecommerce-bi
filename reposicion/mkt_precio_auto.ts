// Reajuste automático de precios en Tienda Nube (Pret a Home), cada DIAS_AUTO días.
//
// Solo toca productos asignados a una estrategia que tenga prendido «Reajustar solo» (config.auto). Las cuentas y las
// protecciones son las de la función marketing-api (nucleo.ts). Frenos: datos de visitas al día, tope por vuelta, no
// pisa precios tocados a mano ni cambios deshechos, no toca variantes sin stock.
//
//   deno run -A reposicion/mkt_precio_auto.ts             → simula (no escribe); muestra cantidades
//   deno run -A reposicion/mkt_precio_auto.ts --aplicar   → escribe, solo si hoy toca (--forzar: aunque no toque)
//
// El registro de GitHub Actions es público: con --aplicar no se imprimen cantidades, productos ni precios.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { automatico, DIAS_AUTO, type Ultimo } from "../supabase/functions/marketing-api/nucleo.ts";
import { deps } from "../supabase/functions/marketing-api/tienda.ts";
import { frenoDeDatos, tocaHoy } from "./mkt_precio_auto_core.ts";

const aplicar = Deno.args.includes("--aplicar"), forzar = Deno.args.includes("--forzar");
if (aplicar && !forzar && !tocaHoy(new Date(), DIAS_AUTO)) { console.log("Hoy no toca reajustar."); Deno.exit(0); }

const config = JSON.parse(Deno.env.get("CONFIG_JSON") || await Deno.readTextFile(new URL("../config.json", import.meta.url)));
const tn = config.channels.tn_pret;
Deno.env.set("ARMADO_CREDENCIALES", JSON.stringify({ tn: { pret: { store_id: tn.store_id, access_token: tn.access_token } } }));
const sb = createClient(config.supabase.url, config.supabase.service_role_key, { auth: { persistSession: false } });

// PostgREST corta en 1000 filas: se pagina siempre con un orden fijo.
async function todo(consulta: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await consulta().range(i, i + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

const estrategias = (await todo(() => sb.from("mkt_estrategias").select("id,nombre,config").order("id"))).filter((e) => e.config?.auto === true);
if (!estrategias.length) { console.log("Ninguna estrategia tiene el reajuste automático prendido."); Deno.exit(0); }

const tablero = await todo(() => sb.rpc("mkt_tablero").order("product_id"));
const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // día de Argentina
const desde = new Date(Date.parse(hoy) - 7 * 86400e3).toISOString().slice(0, 10);
const visitas = await todo(() => sb.from("mkt_producto_dia").select("product_id,fecha,visitas").gte("fecha", desde).lt("fecha", hoy).gt("visitas", 0).order("product_id").order("fecha"));
const freno = frenoDeDatos({ hoy, visitas, actualizado: tablero.map((r) => r.actualizado_at), ahora: Date.now() });
if (freno) { console.error(`No se reajusta: ${freno}`); Deno.exit(1); } // sale con error para que GitHub avise por mail

const asignados = await todo(() => sb.from("mkt_estrategia_productos").select("product_id,estrategia_id").order("product_id"));
const cambios = await todo(() => sb.from("mkt_precio_cambios").select("variant_id,estado,precio_despues,promo_despues").order("id"));
const ultimos = new Map<number, Ultimo>(cambios.map((c) => [Number(c.variant_id), c]));
const color = new Map(tablero.map((r) => [Number(r.product_id), r.semaforo as string | null])); // el tablero trae solo publicados

let errores = 0;
for (const e of estrategias) {
  // Sin color (producto sin datos o no publicado) no se toca.
  const productos = asignados.filter((a) => a.estrategia_id === e.id && color.get(Number(a.product_id)))
    .map((a) => ({ product_id: Number(a.product_id), color: color.get(Number(a.product_id))! }));
  if (!productos.length) continue;
  const r = await automatico(deps(sb, sb), { estrategia_id: e.id, lote: crypto.randomUUID(), productos, ultimos, escribir: aplicar });
  errores += r.errores;
  if (!aplicar) console.log(e.nombre, r);
}
if (errores) { console.error("Hubo precios que no se pudieron cambiar: ver el historial en Estrategias."); Deno.exit(1); }
console.log(aplicar ? "Reajuste terminado." : "Simulación: no se cambió nada.");
