// Parte pura (sin red ni base) de la sincronización de paquetes de Logística. Pruebas: logic_test.ts.
// deno-lint-ignore-file no-explicit-any

export type Canal = "ml" | "tn";
export type Marca = "pret" | "lavan";
export type Ambito = "caba" | "gba" | "fuera" | "desconocido";

export type Datos = {
  comprador: string | null;
  telefono: string | null;
  dni: string | null;
  direccion: string | null;
  localidad: string | null;
  indicaciones: string | null;
  lat: number | null;
  lng: number | null;
  geo_fuente: "mercadolibre" | "georef" | "sin_ubicar" | null;
};

export type Candidato = {
  canal: Canal;
  marca: Marca;
  externo_id: string;
  orden: string;
  codigo: string;
  tipo: { canal: Canal; clave: string; nombre: string };
  ambito: Ambito;
  barrio: string | null;
  cp: string | null;
  datos: Datos;
};

const texto = (v: unknown): string | null => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s || null;
};

export const normalizar = (s: unknown): string =>
  String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Código postal de 4 dígitos ("1425", "C1425ABC" → "1425"). */
export function cp4(v: unknown): string | null {
  const m = String(v ?? "").match(/\d{4}/);
  return m ? m[0] : null;
}

/** Teléfono utilizable; Mercado Libre a veces lo tapa con X. */
export function telefonoUtil(v: unknown): string | null {
  const s = texto(v);
  if (!s || /x{3,}/i.test(s)) return null;
  return s.replace(/\D/g, "").length >= 8 ? s : null;
}

export function ambitoDe(provincia: unknown, cp: string | null, rangosGba: [number, number][]): Ambito {
  const p = normalizar(provincia);
  const n = cp ? Number(cp) : NaN;
  if (p === "ar-c" || p.includes("capital federal") || p === "caba" || p.includes("ciudad autonoma") || p.includes("ciudad de buenos aires")) return "caba";
  if (p.includes("gran buenos aires")) return "gba";
  if (p === "ar-b" || p.includes("buenos aires") || p === "") {
    if (!cp) return "desconocido";
    if (p === "" && n >= 1000 && n <= 1499) return "caba";
    return rangosGba.some(([a, b]) => n >= a && n <= b) ? "gba" : "fuera";
  }
  return "fuera";
}

/** Si la zona está entre las que repartimos. Lo que no se pudo identificar se muestra igual, para revisarlo a mano. */
export const seReparte = (ambito: Ambito, ambitos: string[]): boolean => ambito === "desconocido" || (ambito !== "fuera" && ambitos.includes(ambito));

export type Localidad = { zona_id: number; cp: string | null; nombre: string | null };

/** Zona configurada para un paquete: manda el barrio/localidad; si no está, el código postal. */
export function zonaDe(barrio: string | null, cp: string | null, localidades: Localidad[]): number | null {
  const b = normalizar(barrio);
  const porNombre = b ? localidades.find((l) => l.nombre && normalizar(l.nombre) === b) : undefined;
  return (porNombre ?? (cp ? localidades.find((l) => l.cp === cp) : undefined))?.zona_id ?? null;
}

/** Si un tipo de envío de Tiendanube que aparece por primera vez entra al reparto propio. Queda "sin revisar". */
export function incluirTNPorDefecto(nombre: string): boolean {
  const n = normalizar(nombre);
  if (/envio nube|correo|andreani|oca|retir|sucursal|punto de/.test(n)) return false;
  return /en el dia|express|ninja|zeta|moto|flex/.test(n);
}

/** Pedido de Tiendanube empaquetado (fulfillment PACKED) con envío a domicilio. null = no es un paquete a repartir. */
export function candidatoTN(marca: Marca, o: any, rangosGba: [number, number][]): Candidato | null {
  if (o?.status === "cancelled" || o?.payment_status !== "paid") return null;
  const f = (o.fulfillments ?? []).find((x: any) => x?.status === "PACKED");
  if (!f || f.shipping?.extras?.shippable === false) return null;
  const nombre = texto(f.shipping?.option?.name) ?? texto(o.shipping_option);
  if (!nombre) return null;
  const a = o.shipping_address ?? {};
  const cp = cp4(a.zipcode);
  const ambito = ambitoDe(a.province, cp, rangosGba);
  const ciudad = texto(a.city);
  const localidad = texto(a.locality);
  const ciudadEsCaba = ambitoDe(ciudad, null, rangosGba) === "caba";
  const barrio = localidad ?? (ciudadEsCaba ? null : ciudad);
  const calle = [texto(a.address), texto(a.number)].filter(Boolean).join(" ");
  return {
    canal: "tn",
    marca,
    externo_id: String(o.id),
    orden: String(o.number),
    codigo: `tn|${marca}|${o.number}`,
    tipo: { canal: "tn", clave: nombre, nombre },
    ambito,
    barrio,
    cp,
    datos: {
      comprador: texto(a.name) ?? texto(o.contact_name) ?? texto(o.customer?.name),
      telefono: telefonoUtil(a.phone) ?? telefonoUtil(o.contact_phone) ?? telefonoUtil(o.customer?.phone),
      dni: texto(o.contact_identification) ?? texto(o.customer?.identification),
      direccion: texto(calle),
      localidad: localidad ?? ciudad,
      indicaciones: texto(a.floor),
      lat: null,
      lng: null,
      geo_fuente: null,
    },
  };
}

export const NOMBRE_LOGISTICA_ML: Record<string, string> = {
  self_service: "Mercado Libre Flex",
  cross_docking: "Mercado Libre Colecta",
  xd_drop_off: "Mercado Libre Punto de despacho",
  drop_off: "Mercado Libre Correo",
};

/** ¿El envío de ML es un paquete armado? Listo para despachar, con la etiqueta impresa y que no sea Full. */
export function envioArmado(envio: any, subestados: string[]): boolean {
  return envio?.status === "ready_to_ship" && envio?.logistic_type !== "fulfillment" && subestados.includes(String(envio?.substatus));
}

/** `ordenes` = las órdenes que viajan en ese envío (un carrito tiene varias). */
export function candidatoML(marca: Marca, ordenes: any[], envio: any, subestados: string[], rangosGba: [number, number][]): Candidato | null {
  if (!ordenes.length || !envioArmado(envio, subestados)) return null;
  const r = envio.receiver_address ?? {};
  const cp = cp4(r.zip_code);
  const ambito = ambitoDe(r.state?.id ?? r.state?.name, cp, rangosGba);
  const barrio = ambito === "caba" ? texto(r.neighborhood?.name) : texto(r.city?.name);
  const lat = Number(r.latitude), lng = Number(r.longitude);
  const conCoords = Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
  const o = ordenes[0];
  const clave = String(envio.logistic_type);
  const direccion = texto(r.address_line) ?? texto([r.street_name, r.street_number].filter(Boolean).join(" "));
  return {
    canal: "ml",
    marca,
    externo_id: String(envio.id),
    orden: String(o.pack_id ?? o.id),
    codigo: `ml|${envio.id}`,
    tipo: { canal: "ml", clave, nombre: NOMBRE_LOGISTICA_ML[clave] ?? `Mercado Libre ${clave}` },
    ambito,
    barrio,
    cp,
    datos: {
      comprador: texto(r.receiver_name),
      telefono: telefonoUtil(r.receiver_phone),
      dni: null,
      direccion,
      localidad: texto(r.city?.name),
      indicaciones: texto(r.comment),
      lat: conCoords ? lat : null,
      lng: conCoords ? lng : null,
      geo_fuente: conCoords ? "mercadolibre" : null,
    },
  };
}

/** Documento del comprador en las distintas formas que devuelve Mercado Libre. */
export function dniDeFacturacion(body: any): string | null {
  const directo = body?.buyer?.billing_info?.identification?.number ?? body?.billing_info?.doc_number;
  if (texto(directo)) return texto(directo);
  const extra = (body?.billing_info?.additional_info ?? []).find((x: any) => x?.type === "DOC_NUMBER");
  return texto(extra?.value);
}

/** Consulta a Georef (servicio gratuito del Estado). Solo viajan la dirección y la zona, nunca quién compra. */
export function urlGeoref(direccion: string, localidad: string | null, ambito: Ambito): string | null {
  if (ambito !== "caba" && ambito !== "gba") return null;
  const u = new URL("https://apis.datos.gob.ar/georef/api/direcciones");
  u.searchParams.set("direccion", direccion);
  u.searchParams.set("provincia", ambito === "caba" ? "02" : "06");
  if (ambito === "gba" && localidad) u.searchParams.set("localidad_censal", localidad);
  u.searchParams.set("max", "1");
  return u.toString();
}

export function coordsDeGeoref(body: any): { lat: number; lng: number } | null {
  const u = body?.direcciones?.[0]?.ubicacion;
  return typeof u?.lat === "number" && typeof u?.lon === "number" ? { lat: u.lat, lng: u.lon } : null;
}

export type Existente = { id: number; canal: Canal; marca: Marca; externo_id: string; estado: string };

/** Qué paquetes dejan de estar pendientes (solo de fuentes leídas bien) y cuáles vuelven. Lo asignado no se toca. */
export function reconciliar(existentes: Existente[], vistos: Set<string>, fuentesLeidas: Set<string>) {
  const cerrar: number[] = [], reabrir: number[] = [];
  for (const p of existentes) {
    const visto = vistos.has(`${p.canal}|${p.marca}|${p.externo_id}`);
    if (p.estado === "listo" && !visto && fuentesLeidas.has(`${p.canal}|${p.marca}`)) cerrar.push(p.id);
    if (p.estado === "fuera" && visto) reabrir.push(p.id);
  }
  return { cerrar, reabrir };
}

/** Cantidades para el diagnóstico: cuántos candidatos traen cada dato. No devuelve ningún valor. */
export function presencia(cs: Candidato[]) {
  const cuenta = (f: (c: Candidato) => unknown) => cs.filter((c) => f(c) != null).length;
  return {
    total: cs.length,
    comprador: cuenta((c) => c.datos.comprador),
    telefono: cuenta((c) => c.datos.telefono),
    dni: cuenta((c) => c.datos.dni),
    direccion: cuenta((c) => c.datos.direccion),
    coordenadas: cuenta((c) => c.datos.lat),
    barrio: cuenta((c) => c.barrio),
    cp: cuenta((c) => c.cp),
    ambito: cs.reduce<Record<string, number>>((m, c) => (m[c.ambito] = (m[c.ambito] ?? 0) + 1, m), {}),
  };
}
