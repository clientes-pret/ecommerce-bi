// logistica-sync — arma la lista de paquetes del reparto propio (reposicion/dashboard/logistica/).
//
//   Mercado Libre: envíos listos para despachar con la etiqueta impresa, de las dos cuentas, sin Full.
//   Tiendanube: pedidos empaquetados de las dos tiendas, sin "retira en el local".
//
// Solo LEE en Mercado Libre y Tiendanube. Guarda datos personales únicamente de los paquetes de un tipo de envío
// incluido y de una zona donde repartimos (config ambitos_reparto), en logistica_paquete_datos (se borran solos).
//
//   POST            → sincroniza
//   POST ?diagnostico=1 → NO guarda nada: devuelve solo cantidades (qué datos trae cada fuente)
//
// Quién: la base (pg_cron) con ?t=<token de Vault>, o un usuario del panel dueño/admin.
// Credenciales: las mismas de Armado de pedidos (secrets ARMADO_CREDENCIALES, TN_*_TOKEN, ML_REV_CLIENT_*).
// deno-lint-ignore-file no-explicit-any

import { tieneSistema } from "../_shared/acceso.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { leerPaginado } from "../_shared/paginar.ts";
import {
  candidatoML, candidatoTN, type Candidato, coordsDeGeoref, dniDeFacturacion, envioArmado, type Existente, incluirTNPorDefecto,
  type Localidad, type Marca, presencia, reconciliar, seReparte, telefonoUtil, urlGeoref, zonaDe,
} from "./logic.ts";
import { barrioDe, barrioPorPunto, type CpBarrio } from "./barrios.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const UA = "LogisticaPretAHome (info@pretahome.com)";
const MARCAS: Marca[] = ["pret", "lavan"];
const PRESUPUESTO_MS = 110_000;
const SUBESTADOS = ["printed"];
const GBA_CP: [number, number][] = [[1600, 1899]];

const CRED: any = JSON.parse(Deno.env.get("ARMADO_CREDENCIALES") ?? "{}");
for (const m of MARCAS) {
  const tok = Deno.env.get(`TN_${m.toUpperCase()}_TOKEN`) ?? "";
  if (tok && CRED.tn?.[m]) CRED.tn[m].access_token = tok;
}
{
  const id = Deno.env.get("ML_REV_CLIENT_ID") ?? "", secreto = Deno.env.get("ML_REV_CLIENT_SECRET") ?? "";
  for (const m of MARCAS) if (id && secreto && String(CRED.ml?.[m]?.client_id) === id) CRED.ml[m].client_secret = secreto;
}

function ok<T = any>(r: { data: unknown; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pedir(url: string, headers: Record<string, string>): Promise<{ status: number; body: any }> {
  for (let intento = 0; intento < 3; intento++) {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (r.status === 429 || r.status >= 500) {
      await dormir(1500 * (intento + 1));
      continue;
    }
    return { status: r.status, body: r.ok ? await r.json() : null };
  }
  return { status: 503, body: null };
}

async function enParalelo<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

// ── Tiendanube ──────────────────────────────────────────────────────────────
async function tnEmpaquetados(marca: Marca): Promise<any[]> {
  const c = CRED.tn?.[marca];
  if (!c) throw new Error("faltan credenciales");
  const out: any[] = [];
  const desde = new Date(Date.now() - 45 * 86400_000).toISOString();
  for (let page = 1; page < 20; page++) {
    const q = new URLSearchParams({ status: "open", payment_status: "paid", shipping_status: "unfulfilled", created_at_min: desde, per_page: "200", page: String(page) });
    const r = await pedir(`https://api.tiendanube.com/v1/${c.store_id}/orders?${q}`, { Authentication: `bearer ${c.access_token}`, "User-Agent": UA });
    if (r.status === 404) break; // Tiendanube contesta 404 cuando no hay (más) resultados
    if (!r.body) throw new Error(`Tiendanube respondió ${r.status}`);
    out.push(...r.body);
    if (r.body.length < 200) break;
  }
  return out;
}

// ── Mercado Libre ───────────────────────────────────────────────────────────
const tokens: Partial<Record<Marca, { token: string; vence: number }>> = {};
async function mlToken(marca: Marca): Promise<string> {
  const cache = tokens[marca];
  if (cache && cache.vence > Date.now()) return cache.token;
  const c = CRED.ml?.[marca];
  if (!c) throw new Error("faltan credenciales");
  if (c.refresh_token) {
    const r = await fetch("https://api.mercadolibre.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token }),
    });
    if (r.ok) {
      const t = await r.json();
      tokens[marca] = { token: t.access_token, vence: Date.now() + (Number(t.expires_in) - 600) * 1000 };
      return t.access_token;
    }
    console.error(`No se pudo renovar el token ML ${marca}: ${r.status}`);
  }
  if (c.access_token) return c.access_token;
  throw new Error("sin token");
}
const mlGet = async (marca: Marca, path: string) => pedir(`https://api.mercadolibre.com${path}`, { Authorization: `Bearer ${await mlToken(marca)}` });

/** Envíos listos para despachar de una cuenta, con sus órdenes. `completo` = false si algo no se pudo leer. */
async function mlListos(marca: Marca) {
  const ordenes: any[] = [];
  let completo = true;
  for (let offset = 0; offset < 1500; offset += 50) {
    const r = await mlGet(marca, `/orders/search?seller=${CRED.ml[marca].user_id}&order.status=paid&shipping.status=ready_to_ship&sort=date_desc&limit=50&offset=${offset}`);
    if (!r.body) throw new Error(`búsqueda de órdenes respondió ${r.status}`);
    ordenes.push(...r.body.results);
    if (r.body.results.length < 50) break;
    if (offset === 1450) completo = false;
  }
  const porEnvio = new Map<string, any[]>();
  for (const o of ordenes) if (o.shipping?.id) porEnvio.set(String(o.shipping.id), [...(porEnvio.get(String(o.shipping.id)) ?? []), o]);
  const envios: { envio: any; ordenes: any[] }[] = [];
  await enParalelo([...porEnvio], 12, async ([id, os]) => {
    const r = await mlGet(marca, `/shipments/${id}`);
    if (r.body) envios.push({ envio: r.body, ordenes: os });
    else completo = false;
  });
  return { envios, completo };
}

async function mlDni(marca: Marca, orden: string): Promise<{ status: number; dni: string | null }> {
  const r = await mlGet(marca, `/orders/${orden}/billing_info`);
  return { status: r.status, dni: dniDeFacturacion(r.body) };
}

// ── Lectura de todas las fuentes ────────────────────────────────────────────
async function leerFuentes(subestados: string[], gbaCp: [number, number][]) {
  const candidatos: Candidato[] = [];
  const idOrdenML = new Map<string, string>();      // codigo → id de una orden (para la facturación)
  const leidas = new Set<string>();
  const errores: Record<string, string> = {};
  const flex: { marca: Marca; envio: string }[] = [];  // todos los Flex listos (impresos o no), para el diagnóstico
  const estadosML: Record<string, number> = {};
  await Promise.all(MARCAS.flatMap((marca) => [
    (async () => {
      try {
        for (const o of await tnEmpaquetados(marca)) {
          const c = candidatoTN(marca, o, gbaCp);
          if (c) candidatos.push(c);
        }
        leidas.add(`tn|${marca}`);
      } catch (e) {
        errores[`tn ${marca}`] = (e as Error).message;
      }
    })(),
    (async () => {
      try {
        const { envios, completo } = await mlListos(marca);
        for (const { envio, ordenes } of envios) {
          const k = `${envio.logistic_type} / ${envio.status} / ${envio.substatus}`;
          estadosML[k] = (estadosML[k] ?? 0) + 1;
          if (envio.logistic_type === "self_service") flex.push({ marca, envio: String(envio.id) });
          if (!envioArmado(envio, subestados)) continue;
          const c = candidatoML(marca, ordenes, envio, subestados, gbaCp);
          if (c) {
            candidatos.push(c);
            idOrdenML.set(c.codigo, String(ordenes[0].id));
          }
        }
        if (completo) leidas.add(`ml|${marca}`);
        else errores[`ml ${marca}`] = "lectura incompleta";
      } catch (e) {
        errores[`ml ${marca}`] = (e as Error).message;
      }
    })(),
  ]));
  return { candidatos, idOrdenML, leidas, errores, estadosML, flex };
}

// ── Diagnóstico: solo cantidades, no guarda nada ────────────────────────────
async function diagnostico() {
  const f = await leerFuentes(SUBESTADOS, GBA_CP);
  const grupos = new Map<string, Candidato[]>();
  for (const c of f.candidatos) {
    const k = `${c.canal} ${c.marca} · ${c.tipo.nombre}`;
    grupos.set(k, [...(grupos.get(k) ?? []), c]);
  }
  const facturacion: Record<string, { probados: number; con_dni: number; estados: Record<number, number> }> = {};
  for (const marca of MARCAS) {
    const muestra = f.candidatos.filter((c) => c.canal === "ml" && c.marca === marca && c.tipo.clave === "self_service").slice(0, 10);
    const r = { probados: muestra.length, con_dni: 0, estados: {} as Record<number, number> };
    await enParalelo(muestra, 4, async (c) => {
      const d = await mlDni(marca, f.idOrdenML.get(c.codigo)!);
      r.estados[d.status] = (r.estados[d.status] ?? 0) + 1;
      if (d.dni) r.con_dni++;
    });
    facturacion[marca] = r;
  }
  // ¿Hay teléfono en algún formato del envío? Se mira una muestra de Flex y solo se cuenta.
  const telefonos: Record<string, Record<string, number>> = {};
  await enParalelo(MARCAS.flatMap((m) => f.flex.filter((x) => x.marca === m).slice(0, 25)), 6, async ({ marca, envio }) => {
    for (const formato of ["comun", "nuevo"]) {
      const r = await pedir(`https://api.mercadolibre.com/shipments/${envio}`, {
        Authorization: `Bearer ${await mlToken(marca)}`, ...(formato === "nuevo" ? { "x-format-new": "true" } : {}),
      });
      const crudo = formato === "nuevo" ? r.body?.destination?.receiver_phone : r.body?.receiver_address?.receiver_phone;
      const como = !r.body ? "sin respuesta" : !crudo ? "no viene" : telefonoUtil(crudo) ? "utilizable" : "tapado o incompleto";
      const k = `${marca} formato ${formato}`;
      telefonos[k] ??= {};
      telefonos[k][como] = (telefonos[k][como] ?? 0) + 1;
    }
  });
  return {
    telefono_flex: telefonos,
    fuentes_leidas: [...f.leidas].sort(),
    errores: f.errores,
    estados_ml: f.estadosML,
    paquetes: Object.fromEntries([...grupos].map(([k, cs]) => [k, presencia(cs)])),
    facturacion_ml: facturacion,
  };
}

// ── Sincronización ──────────────────────────────────────────────────────────
/** Barrio de CABA apenas se conoce la ubicación; de paso completa la zona si todavía no tenía. */
async function ponerBarrio(paquete: number, ambito: string, lat: number | null, lng: number | null, localidades: Localidad[]) {
  const barrio = ambito === "caba" ? barrioPorPunto(lat, lng) : null;
  if (!barrio) return;
  const p = ok<{ cp: string | null; zona_id: number | null }>(await db.from("logistica_paquetes").update({ barrio }).eq("id", paquete).select("cp,zona_id").single());
  const zona = p.zona_id ? null : zonaDe(barrio, p.cp, localidades);
  if (zona) ok(await db.from("logistica_paquetes").update({ zona_id: zona }).eq("id", paquete));
}

async function sincronizar() {
  const t0 = Date.now();
  const config = Object.fromEntries(ok<any[]>(await db.from("logistica_config").select("clave,valor")).map((r) => [r.clave, r.valor]));
  const f = await leerFuentes(config.ml_subestados ?? SUBESTADOS, config.gba_cp ?? GBA_CP);

  // 1) Tipos de envío: los nuevos se anotan sin revisar.
  const leerTipos = async () => ok<any[]>(await db.from("logistica_tipos_envio").select("id,canal,clave,incluir").order("id"));
  let tipos = await leerTipos();
  const nuevos = new Map<string, Candidato["tipo"]>();
  for (const c of f.candidatos) if (!tipos.some((t) => t.canal === c.tipo.canal && t.clave === c.tipo.clave)) nuevos.set(`${c.tipo.canal}|${c.tipo.clave}`, c.tipo);
  if (nuevos.size) {
    ok(await db.from("logistica_tipos_envio").upsert(
      [...nuevos.values()].map((t) => ({ ...t, incluir: t.canal === "tn" && incluirTNPorDefecto(t.nombre) })),
      { onConflict: "canal,clave", ignoreDuplicates: true },
    ));
    tipos = await leerTipos();
  }
  const tipoDe = (c: Candidato) => tipos.find((t) => t.canal === c.tipo.canal && t.clave === c.tipo.clave)!;
  for (const t of tipos) {
    const n = f.candidatos.filter((c) => tipoDe(c).id === t.id).length;
    ok(await db.from("logistica_tipos_envio").update(n ? { pendientes: n, visto_at: new Date().toISOString() } : { pendientes: 0 }).eq("id", t.id));
  }

  // 2) Paquetes. Un tipo excluido no se guarda (ni sus datos).
  const incluidos = f.candidatos.filter((c) => tipoDe(c).incluir);
  const localidades = ok<Localidad[]>(await db.from("logistica_localidades").select("zona_id,cp,nombre").order("id"));
  const tablaCp = new Map(ok<CpBarrio[]>(await db.from("logistica_cp_barrios").select("cp,barrio,seguridad,fuente").order("cp").limit(1000)).map((x) => [x.cp, x]));
  // Ubicaciones ya conocidas (Georef o puestas a mano): con ellas se saca el barrio de CABA.
  const ubicados = await leerPaginado<any>((a, b) =>
    db.from("logistica_paquetes").select("id,codigo,logistica_paquete_datos(lat,lng)").in("estado", ["listo", "asignado", "en_reparto", "fallido"]).order("id").range(a, b));
  const puntos = new Map(ubicados.map((p) => [p.codigo, Array.isArray(p.logistica_paquete_datos) ? p.logistica_paquete_datos[0] : p.logistica_paquete_datos]));
  for (const c of incluidos) c.barrio = barrioDe(c, puntos.get(c.codigo) ?? undefined, tablaCp);
  // Los "fuera" viejos no vuelven: alcanza con mirar los cerrados en los últimos 45 días.
  const hace45 = new Date(Date.now() - 45 * 86400_000).toISOString();
  const existentes = await leerPaginado<Existente>((a, b) =>
    db.from("logistica_paquetes").select("id,canal,marca,externo_id,estado").in("estado", ["listo", "fuera"])
      .or(`estado.eq.listo,cerrado_at.gt."${hace45}"`).order("id").range(a, b));
  const ahora = new Date().toISOString();
  let guardados = 0;
  for (let i = 0; i < incluidos.length; i += 200) {
    const tanda = incluidos.slice(i, i + 200);
    const filas = ok<any[]>(await db.from("logistica_paquetes").upsert(tanda.map((c) => ({
      canal: c.canal, marca: c.marca, externo_id: c.externo_id, orden: c.orden, codigo: c.codigo, tipo_envio_id: tipoDe(c).id,
      ambito: c.ambito, barrio: c.barrio, cp: c.cp, visto_at: ahora,
    })), { onConflict: "canal,marca,externo_id" }).select("id,codigo,zona_id"));
    guardados += filas.length;
    // La zona se completa solo si falta: una puesta a mano desde el panel no se pisa.
    const porZona = new Map<number, number[]>();
    for (const fila of filas) {
      if (fila.zona_id) continue;
      const c = tanda.find((x) => x.codigo === fila.codigo)!;
      const zona = zonaDe(c.barrio, c.cp, localidades);
      if (zona) porZona.set(zona, [...(porZona.get(zona) ?? []), fila.id]);
    }
    for (const [zona, ids] of porZona) ok(await db.from("logistica_paquetes").update({ zona_id: zona }).in("id", ids));
  }

  // 3) Los que dejaron de estar pendientes (los despachó otro, se cancelaron) o se excluyeron, y los que volvieron.
  const vistos = new Set(incluidos.map((c) => `${c.canal}|${c.marca}|${c.externo_id}`));
  const { cerrar, reabrir } = reconciliar(existentes, vistos, f.leidas);
  for (let i = 0; i < cerrar.length; i += 200) {
    ok(await db.from("logistica_paquetes").update({ estado: "fuera", cerrado_at: ahora }).in("id", cerrar.slice(i, i + 200)).eq("estado", "listo"));
  }
  for (let i = 0; i < reabrir.length; i += 200) {
    ok(await db.from("logistica_paquetes").update({ estado: "listo", cerrado_at: null }).in("id", reabrir.slice(i, i + 200)).eq("estado", "fuera"));
  }

  // 4) Datos personales de los que están donde repartimos y todavía no los tienen completos.
  const abiertos = await leerPaginado<any>((a, b) =>
    db.from("logistica_paquetes").select("id,codigo,logistica_paquete_datos(paquete_id,dni,geo_fuente)").eq("estado", "listo").order("id").range(a, b));
  const ambitos: string[] = config.ambitos_reparto ?? ["caba"];
  const porCodigo = new Map(incluidos.filter((c) => seReparte(c.ambito, ambitos)).map((c) => [c.codigo, c]));
  const faltan = abiertos.filter((p) => porCodigo.has(p.codigo) && !p.logistica_paquete_datos);
  let datos = 0;
  await enParalelo(faltan, 6, async (p) => {
    if (Date.now() - t0 > PRESUPUESTO_MS) return; // lo que no entra se completa en la corrida siguiente
    const c = porCodigo.get(p.codigo)!;
    const d = { ...c.datos };
    if (c.canal === "ml") d.dni = (await mlDni(c.marca, f.idOrdenML.get(c.codigo)!).catch(() => ({ dni: null }))).dni;
    if (d.lat == null && d.direccion) {
      const url = urlGeoref(d.direccion, d.localidad, c.ambito);
      try {
        const r = url ? await pedir(url, {}) : null;
        const geo = r ? coordsDeGeoref(r.body) : null;
        if (geo) Object.assign(d, geo, { geo_fuente: "georef" });
        else if (!r || r.body) d.geo_fuente = "sin_ubicar"; // si Georef falló queda vacío y se reintenta
      } catch (e) {
        console.error(`georef paquete ${p.id}: ${(e as Error).name}`);
      }
    }
    ok(await db.from("logistica_paquete_datos").upsert({ paquete_id: p.id, ...d }, { onConflict: "paquete_id" }));
    if (d.geo_fuente === "georef") await ponerBarrio(p.id, c.ambito, d.lat, d.lng, localidades);
    datos++;
  });

  // 5) Reintento de ubicación de los que quedaron sin coordenadas porque Georef no contestó.
  const sinGeo = ok<any[]>(await db.from("logistica_paquete_datos")
    .select("paquete_id,direccion,localidad,logistica_paquetes!inner(ambito,estado)")
    .is("geo_fuente", null).not("direccion", "is", null).eq("logistica_paquetes.estado", "listo").order("paquete_id").limit(50));
  await enParalelo(sinGeo, 4, async (s) => {
    if (Date.now() - t0 > PRESUPUESTO_MS) return;
    const url = urlGeoref(s.direccion, s.localidad, s.logistica_paquetes.ambito);
    const r = url ? await pedir(url, {}).catch(() => null) : null;
    if (!r?.body) return;
    const geo = coordsDeGeoref(r.body);
    ok(await db.from("logistica_paquete_datos").update(geo ? { ...geo, geo_fuente: "georef" } : { geo_fuente: "sin_ubicar" }).eq("paquete_id", s.paquete_id));
    if (geo) await ponerBarrio(s.paquete_id, s.logistica_paquetes.ambito, geo.lat, geo.lng, localidades);
  });

  return {
    fuentes_leidas: [...f.leidas].sort(), errores: f.errores, armados: f.candidatos.length, incluidos: incluidos.length, guardados,
    cerrados: cerrar.length, reabiertos: reabrir.length, datos_completados: datos, datos_pendientes: faltan.length - datos,
    segundos: Math.round((Date.now() - t0) / 1000),
  };
}

async function autorizado(req: Request, url: URL): Promise<boolean> {
  const t = url.searchParams.get("t");
  if (t) {
    const { data, error } = await db.rpc("rev_sync_token_valido", { p: t });
    return !error && data === true;
  }
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "").trim();
  if (!jwt) return false;
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user) return false;
  const p = ok<{ rol: string; sistemas: string[] } | null>(await db.from("cc_perfiles").select("rol,sistemas").eq("id", data.user.id).maybeSingle());
  return tieneSistema(p, "logistica");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
  const url = new URL(req.url);
  try {
    if (!(await autorizado(req, url))) return json({ error: "No autorizado." }, 401);
    if (url.searchParams.get("diagnostico") === "1") return json(await diagnostico());
    const corrida = ok<{ id: number }>(await db.from("logistica_sync_corridas").insert({}).select("id").single());
    try {
      const resumen = await sincronizar();
      ok(await db.from("logistica_sync_corridas").update({ fin: new Date().toISOString(), ok: !Object.keys(resumen.errores).length, resumen }).eq("id", corrida.id));
      return json(resumen);
    } catch (e) {
      await db.from("logistica_sync_corridas").update({ fin: new Date().toISOString(), ok: false, resumen: { error: (e as Error).message } }).eq("id", corrida.id);
      throw e;
    }
  } catch (e) {
    console.error("logistica-sync:", (e as Error).message);
    return json({ error: (e as Error).message }, 500);
  }
});
