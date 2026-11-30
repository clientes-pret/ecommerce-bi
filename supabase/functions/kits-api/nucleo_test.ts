// deno test supabase/functions/kits-api/nucleo_test.ts
// deno-lint-ignore-file no-explicit-any
import { cuerpoKit, type Deps, marcar, Pedido, publicar, type Respuesta, revisar, subirImagen } from "./nucleo.ts";

const igual = (a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`esperaba ${JSON.stringify(b)} y vino ${JSON.stringify(a)}`);
};
async function falla(f: () => Promise<unknown>, parte: string) {
  try { await f(); } catch (e) {
    if (!(e as Error).message.includes(parte)) throw e;
    return;
  }
  throw new Error(`tenía que fallar con "${parte}"`);
}

function mundo(opciones: { crear?: Respuesta | "corte"; estado?: string } = {}) {
  const fila: any = {
    id: 1, estado: opciones.estado ?? "propuesta", titulo: "Kit Sábanas + Cubrecama Queen",
    componentes: [
      { up: "MLAU1", item_id: "MLA1", sku: "A", precio: 100, tipo_publicacion: "gold_special", foto_id: "F1", foto: "https://x/1.jpg" },
      { up: "MLAU2", item_id: "MLA2", sku: "B", precio: 200 },
    ],
  };
  const llamadas: [string, string, any?][] = [];
  const d: Deps = {
    ml: (metodo, path, cuerpo) => {
      llamadas.push([metodo, path, cuerpo]);
      if (path.includes("sale_price")) return Promise.resolve({ status: 200, body: { amount: path.includes("MLA1/") ? 100 : 200 } });
      if (metodo === "POST") {
        if (opciones.crear === "corte") return Promise.reject(new Error("timeout"));
        return Promise.resolve(opciones.crear ?? { status: 201, body: { id: "MLA999", permalink: "https://ml/999" } });
      }
      if (metodo === "PUT") return Promise.resolve({ status: 200, body: {} });
      return Promise.resolve({ status: 200, body: { status: "active", price: 300, pictures: [{ id: "VIEJA" }], permalink: "https://ml/999" } });
    },
    subirFoto: () => Promise.resolve({ status: 201, body: { id: "NUEVA" } }),
    vendedor: () => Promise.resolve("1"),
    leer: () => Promise.resolve({ ...fila }),
    cambiar: (_id, desde, campos) => {
      if (!desde.includes(fila.estado)) return Promise.resolve(null);
      Object.assign(fila, campos);
      return Promise.resolve({ ...fila });
    },
  };
  return { d, fila, llamadas, creados: () => llamadas.filter(([m]) => m === "POST") };
}
const quien = { nombre: "Prueba" };
const pedido = { id: 1, titulo: "Kit Sábanas + Cubrecama Queen", precio: 270, suma_revisada: 300 };
const foto = { bytes: new Uint8Array([1, 2, 3]), nombre: "a.jpg", tipo: "image/jpeg" };

Deno.test("revisar calcula el 10 % sobre lo que se paga hoy", async () => {
  const r = await revisar(mundo().d, { id: 1 });
  igual([r.suma_hoy, r.precio_kit, r.problemas], [300, 270, []]);
});

Deno.test("al publicar guarda los precios por producto que se leyeron en ese momento", async () => {
  const m = mundo();
  m.fila.componentes[0].precio = 80; // el de la propuesta; hoy vale 100
  await publicar(m.d, pedido, null, quien);
  igual([m.fila.componentes.map((c: any) => c.precio), m.fila.suma_hoy], [[100, 200], 300]);
  igual(m.fila.componentes[0].foto_id, "F1"); // lo demás se conserva
});

Deno.test("el kit lleva cada producto una vez y precio manual", () => {
  const c = cuerpoKit(mundo().fila, "Kit", 270, null);
  igual(c.bundle.components, [{ type: "user_product", user_product_id: "MLAU1", quantity: 1, automatic_price: null }, { type: "user_product", user_product_id: "MLAU2", quantity: 1, automatic_price: null }]);
  igual([c.family_name, c.price, c.listing_type_id, "thumbnail" in c], ["Kit", 270, "gold_special", false]);
});

Deno.test("publicar con imagen: crea una vez y pone la imagen primera", async () => {
  const m = mundo();
  await publicar(m.d, pedido, foto, quien);
  igual([m.fila.estado, m.fila.ml_item_id, m.fila.foto_propia, m.fila.aviso], ["publicada", "MLA999", true, null]);
  igual(m.creados().length, 1);
  igual(m.llamadas.find(([x]) => x === "PUT")![2], { pictures: [{ id: "NUEVA" }, { id: "VIEJA" }] });
  await falla(() => publicar(m.d, pedido, null, quien), "ya no está como propuesta");
});

Deno.test("no publica si cambió el precio, el título o el precio del kit están mal", async () => {
  const m = mundo();
  await falla(() => publicar(m.d, { ...pedido, suma_revisada: 280 }, null, quien), "Cambió el precio");
  await falla(() => publicar(m.d, { ...pedido, titulo: "x" }, null, quien), "entre 5 y 60");
  await falla(() => publicar(m.d, { ...pedido, precio: 301 }, null, quien), "no superar");
  await falla(() => publicar(m.d, pedido, { ...foto, tipo: "image/gif" }, quien), "JPG o PNG");
  igual([m.creados().length, m.fila.estado], [0, "propuesta"]);
});

Deno.test("si ML rechaza, vuelve a propuesta con el motivo", async () => {
  const m = mundo({ crear: { status: 400, body: { message: "validation", cause: [{ message: "duplicado" }] } } });
  await falla(() => publicar(m.d, pedido, null, quien), "duplicado");
  igual(m.fila.estado, "propuesta");
});

Deno.test("si no se sabe si se creó, queda trabado hasta liberarlo", async () => {
  for (const crear of ["corte" as const, { status: 502, body: null }]) {
    const m = mundo({ crear });
    await falla(() => publicar(m.d, pedido, null, quien), "No sé si");
    igual(m.fila.estado, "publicando");
    await falla(() => publicar(m.d, pedido, null, quien), "ya no está como propuesta");
    await marcar(m.d, "liberar", { id: 1 }, quien);
    igual(m.fila.estado, "propuesta");
  }
});

Deno.test("imagen solo en kits publicados; descartar y restaurar", async () => {
  const m = mundo();
  await falla(() => subirImagen(m.d, { id: 1 }, foto), "todavía no tiene publicación");
  await marcar(m.d, "descartar", { id: 1 }, quien);
  igual(m.fila.estado, "descartada");
  await marcar(m.d, "restaurar", { id: 1 }, quien);
  igual(m.fila.estado, "propuesta");
});

Deno.test("en una tanda frena el rechazo de ML o lo dudoso, no un problema de un solo kit", async () => {
  const frena = async (f: () => Promise<unknown>) => {
    try { await f(); } catch (e) { return (e as Pedido).frenar; }
    throw new Error("tenía que fallar");
  };
  igual(await frena(() => publicar(mundo({ crear: { status: 400, body: {} } }).d, pedido, null, quien)), true);
  igual(await frena(() => publicar(mundo({ crear: "corte" }).d, pedido, null, quien)), true);
  igual(await frena(() => publicar(mundo().d, { ...pedido, suma_revisada: 1 }, null, quien)), false);
  igual(await frena(() => publicar(mundo({ estado: "publicada" }).d, pedido, null, quien)), false);
});
