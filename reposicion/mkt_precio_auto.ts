// Reajuste automático de precios en Tienda Nube (Pret a Home), cada DIAS_AUTO días.
//
// Solo toca productos asignados a una estrategia que tenga prendido «Reajustar solo» (config.auto). Las cuentas y las
// protecciones son las de la función marketing-api (nucleo.ts). Frenos: datos de visitas al día, tope por vuelta, no
// pisa precios tocados a mano ni cambios deshechos; a las variantes sin stock solo les iguala el precio de su medida.
//
//   deno run -A reposicion/mkt_precio_auto.ts             → simula (no escribe); muestra cantidades
//   deno run -A reposicion/mkt_precio_auto.ts --aplicar   → escribe, solo si hoy toca (--forzar: aunque no toque)
//   --solo-sin-stock: solo iguala los colores sin stock al precio de su medida (se suma a cualquiera de arriba).
//   deno run -A reposicion/mkt_precio_auto.ts --aplicar --pedidos → atiende los «Reajustar ahora» de la pantalla
//       (mkt_precio_auto_pedidos en estado «pedido»): solo esas estrategias, tengan o no el automático prendido.
//
// El registro de GitHub Actions es público: con --aplicar no se imprimen cantidades, productos ni precios.
// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { automatico, DIAS_AUTO, type Ultimo } from "../supabase/functions/marketing-api/nucleo.ts";
import { deps } from "../supabase/functions/marketing-api/tienda.ts";
import { frenoDeDatos, tocaHoy } from "./mkt_precio_auto_core.ts";

const soloSinStock = Deno.args.includes("--solo-sin-stock"); // solo iguala colores sin stock al precio de su medida
const aplicar = Deno.args.includes("--aplicar"), forzar = Deno.args.includes("--forzar"), conPedidos = Deno.args.includes("--pedidos");
if (aplicar && !forzar && !conPedidos && !tocaHoy(new Date(), DIAS_AUTO)) { console.log("Hoy no toca reajustar."); Deno.exit(0); }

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

// Pedidos de «Reajustar ahora»: se toman todos los pendientes (si GitHub descartó una corrida en cola, esta los atiende).
let pedidos: any[] = [];
if (conPedidos) {
  pedidos = await todo(() => sb.from("mkt_precio_auto_pedidos").select("id,estrategia_id,pedido_nombre").eq("estado", "pedido").order("id"));
  if (!pedidos.length) { console.log("No hay pedidos pendientes."); Deno.exit(0); }
  if (aplicar) await marcarPedidos(pedidos.map((p) => p.id), { estado: "corriendo" });
}
async function marcarPedidos(ids: number[], cambios: Record<string, unknown>) {
  if (!ids.length) return;
  const { error } = await sb.from("mkt_precio_auto_pedidos").update(cambios).in("id", ids);
  if (error) console.error("No se pudo anotar el pedido:", error.message);
}
const terminar = (ids: number[], estado: string, extra: Record<string, unknown> = {}) =>
  aplicar ? marcarPedidos(ids, { estado, terminado_at: new Date().toISOString(), ...extra }) : Promise.resolve();

const pedidasIds = new Set(pedidos.map((p) => Number(p.estrategia_id)));
const estrategias = (await todo(() => sb.from("mkt_estrategias").select("id,nombre,config").order("id")))
  .filter((e) => (conPedidos ? pedidasIds.has(Number(e.id)) : e.config?.auto === true));
const idsDe = (estrategia_id: number) => pedidos.filter((p) => Number(p.estrategia_id) === estrategia_id).map((p) => p.id);
if (conPedidos) await terminar(pedidos.filter((p) => !estrategias.some((e) => Number(e.id) === Number(p.estrategia_id))).map((p) => p.id), "error", { detalle: "La estrategia ya no existe." });
if (!estrategias.length) { console.log(conPedidos ? "Las estrategias pedidas ya no existen." : "Ninguna estrategia tiene el reajuste automático prendido."); Deno.exit(0); }

const tablero = await todo(() => sb.rpc("mkt_tablero").order("product_id"));
const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // día de Argentina
const desde = new Date(Date.parse(hoy) - 7 * 86400e3).toISOString().slice(0, 10);
const visitas = await todo(() => sb.from("mkt_producto_dia").select("product_id,fecha,visitas").gte("fecha", desde).lt("fecha", hoy).gt("visitas", 0).order("product_id").order("fecha"));
const freno = frenoDeDatos({ hoy, visitas, actualizado: tablero.map((r) => r.actualizado_at), ahora: Date.now() });
if (freno) { // sale con error para que GitHub avise por mail
  await terminar(pedidos.map((p) => p.id), "frenado", { detalle: `No se cambió nada: ${freno}` });
  console.error(`No se reajusta: ${freno}`); Deno.exit(1);
}

const asignados = await todo(() => sb.from("mkt_estrategia_productos").select("product_id,estrategia_id").order("product_id"));
const cambios = await todo(() => sb.from("mkt_precio_cambios").select("variant_id,estado,precio_despues,promo_despues").order("id"));
const ultimos = new Map<number, Ultimo>(cambios.map((c) => [Number(c.variant_id), c]));
const color = new Map(tablero.map((r) => [Number(r.product_id), r.semaforo as string | null])); // el tablero trae solo publicados

let errores = 0;
for (const e of estrategias) {
  // Sin color (producto sin datos o no publicado) no se toca.
  const productos = asignados.filter((a) => a.estrategia_id === e.id && color.get(Number(a.product_id)))
    .map((a) => ({ product_id: Number(a.product_id), color: color.get(Number(a.product_id))! }));
  const ids = idsDe(Number(e.id));
  if (!productos.length) { await terminar(ids, "listo", { resumen: { cambiados: 0, sin_productos: true } }); continue; }
  const lote = crypto.randomUUID();
  const quien = ids.length ? `Automático (pedido por ${pedidos.find((p) => ids.includes(p.id))?.pedido_nombre || "—"})` : undefined;
  try {
    const r = await automatico(deps(sb, sb), { estrategia_id: e.id, lote, productos, ultimos, escribir: aplicar, quien, soloSinStock });
    errores += r.errores;
    await terminar(ids, "listo", { resumen: r, lote: r.cambiados ? lote : null });
    if (!aplicar) console.log(e.nombre, r);
  } catch (err) {
    errores++;
    await terminar(ids, "error", { detalle: `Se cortó: ${(err as Error).message}`, lote });
    console.error("Se cortó una estrategia.");
  }
}
if (errores) { console.error("Hubo precios que no se pudieron cambiar: ver el historial en Estrategias."); Deno.exit(1); }
console.log(aplicar ? "Reajuste terminado." : "Simulación: no se cambió nada.");
