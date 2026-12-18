// Tienda Nube y base: lo usan la función marketing-api y el reajuste automático (reposicion/mkt_precio_auto.ts).
// deno-lint-ignore-file no-explicit-any
import { type Deps, leerProducto, leerVariante } from "./nucleo.ts";

function credenciales(): { store_id: string; token: string } {
  const c = JSON.parse(Deno.env.get("ARMADO_CREDENCIALES") ?? "{}")?.tn?.pret;
  const token = Deno.env.get("TN_PRET_TOKEN") || c?.access_token;
  if (!c?.store_id || !token) throw new Error("Faltan las credenciales de Tienda Nube de Pret en la función.");
  return { store_id: String(c.store_id), token };
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ultimaEscritura = 0;

async function tn(path: string, init: RequestInit = {}): Promise<Response> {
  const c = credenciales();
  for (let intento = 0; ; intento++) {
    const r = await fetch(`https://api.tiendanube.com/v1/${c.store_id}${path}`, {
      ...init,
      headers: { Authentication: `bearer ${c.token}`, "User-Agent": "MarketingPrecios (info@pretahome.com)", "Content-Type": "application/json" },
    });
    // Reintentar es seguro: pedir de nuevo el mismo precio no cambia el resultado.
    if ((r.status === 429 || r.status >= 500) && intento < 3) { await r.body?.cancel(); await espera(1500 * (intento + 1)); continue; }
    return r;
  }
}

export function deps(servicio: any, usuario: any): Deps {
  const ok = <T>({ data, error }: { data: T; error: any }): T => { if (error) throw new Error(error.message); return data; };
  return {
    async productos(ids) {
      const out = [];
      for (let i = 0; i < ids.length; i += 100) {
        const r = await tn(`/products?ids=${ids.slice(i, i + 100).join(",")}&per_page=200`);
        if (r.status === 404) { await r.body?.cancel(); continue; }
        if (!r.ok) throw new Error(`Tienda Nube no respondió (${r.status}).`);
        out.push(...(await r.json()).map(leerProducto));
      }
      return out;
    },
    async escribir(productId, variantId, precio, promo) {
      const falta = 550 - (Date.now() - ultimaEscritura);
      if (falta > 0) await espera(falta);
      ultimaEscritura = Date.now();
      const r = await tn(`/products/${productId}/variants/${variantId}`, {
        method: "PUT",
        // Para sacar el promocional hay que mandar "" (probado el 18/12/2026): con null Tienda Nube deja el viejo guardado.
        body: JSON.stringify({ price: precio.toFixed(2), promotional_price: promo === null ? "" : promo.toFixed(2) }),
      });
      if (!r.ok) throw new Error(`Tienda Nube respondió ${r.status}: ${(await r.text()).slice(0, 160)}`);
      const crudo = await r.json();
      const leida = leerVariante(crudo);
      // Un promocional viejo más alto que el precio no se ve hoy, pero vuelve si el precio sube: si se pidió sacarlo, cuenta como no hecho.
      const quedo = Number(crudo.promotional_price);
      if (promo === null && crudo.promotional_price != null && quedo > 0) return { ...leida, promo: quedo };
      return leida;
    },
    estrategia: async (id) => ok(await servicio.from("mkt_estrategias").select("id,nombre,config").eq("id", id).maybeSingle()),
    comisiones: async () => ok(await usuario.rpc("mkt_comisiones")) as any,
    registrar: async (filas) => ok(await servicio.from("mkt_precio_cambios").insert(filas).select("id")) as any,
    marcar: async (id, campos) => { ok(await servicio.from("mkt_precio_cambios").update(campos).eq("id", id)); },
    cambiosDeLote: async (lote) => ok(await servicio.from("mkt_precio_cambios").select("*").eq("lote", lote).eq("estado", "aplicado").order("id")) as any,
    async reflejar(productId, precios, estrategiaId) {
      const p = ok(await servicio.from("mkt_producto").select("variantes").eq("product_id", productId).maybeSingle()) as any;
      if (p) {
        const variantes = p.variantes.map((v: any) => (precios.has(Number(v.id)) ? { ...v, ...precios.get(Number(v.id)) } : v));
        ok(await servicio.from("mkt_producto").update({ variantes }).eq("product_id", productId));
      }
      if (estrategiaId) ok(await servicio.from("mkt_estrategia_productos").upsert({ product_id: productId, estrategia_id: estrategiaId, asignado_at: new Date().toISOString() }, { onConflict: "product_id" }));
    },
    async preciosML(skus) {
      const out = new Map<string, any>();
      for (let i = 0; i < skus.length; i += 200) {
        const filas = ok(await servicio.from("mkt_ml_precios").select("sku,clasica,clasica_tachado,c3,c6,c12,visto_at").in("sku", skus.slice(i, i + 200))) as any[];
        for (const f of filas) out.set(String(f.sku).toUpperCase(), f);
      }
      return out;
    },
  };
}
