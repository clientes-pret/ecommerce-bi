// reposicion/dashboard/fabricacion/fab-calc.js — cuentas de la pantalla de Fabricación (puras, con tests:
// deno test reposicion/tests/fab_calc_test.js). Los datos salen de la función fab_calcular de la base.
//
// Velocidad por pool, como en Reposición: depósito = ventas de depósito (Tiendanube + ML no Full) ÷ días con stock en
// depósito; Full = ventas ML Full ÷ días con stock en Full. La velocidad total es la suma de las dos (no se divide
// todo por "días con stock en algún lado": un producto agotado en depósito pero con Full parecería vender menos).
// Proyección = velocidad diaria × días a proyectar. A fabricar = proyección − stock de hoy (depósito + Full), nunca < 0.

export const POCOS_DIAS = 14; // con menos días con stock, la velocidad es poco confiable

const div = (a, b) => (b > 0 ? (Number(a) || 0) / b : 0);
export const velDiaDep = (f) => div(f.ventas_dep, f.dias_stock_dep);
export const velDiaFull = (f) => div(f.ventas_full, f.dias_stock_full);
export const velDia = (f) => velDiaDep(f) + velDiaFull(f);
export const velSemana = (f) => velDia(f) * 7;
export const velSemanaDep = (f) => velDiaDep(f) * 7;
export const velSemanaFull = (f) => velDiaFull(f) * 7;
export const stockHoy = (f) => (Number(f.stock_deposito) || 0) + (Number(f.stock_full) || 0);
export const proyeccion = (f, dias) => Math.round(velDia(f) * dias);
export const aFabricar = (f, dias) => Math.max(0, Math.round(velDia(f) * dias - stockHoy(f)));

// Avisos cortos para que Martín sepa cuándo desconfiar del número.
export function avisos(f, diasPedidos) {
  const a = [];
  if (!f.ventas) a.push(f.dias_stock ? 'Sin ventas en el período' : 'Sin stock en todo el período: probá con más días');
  else {
    for (const [donde, v, d] of [['Depósito', f.ventas_dep, f.dias_stock_dep], ['Full', f.ventas_full, f.dias_stock_full]])
      if (v > 0 && d < POCOS_DIAS) a.push(`${donde}: solo ${d} día${d === 1 ? '' : 's'} con stock, el número puede salir alto`);
  }
  if (f.ventas && diasPedidos && f.dias_periodo < diasPedidos) a.push(`Vende desde el ${fechaCorta(f.primera_venta)}: se mide desde ahí`);
  return a;
}

export const fechaCorta = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '—');

// Búsqueda: todas las palabras tienen que aparecer (en nombre, SKU o categoría), sin importar tildes ni mayúsculas.
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function buscar(productos, texto, max = 40) {
  const palabras = norm(texto).split(/\s+/).filter(Boolean);
  if (!palabras.length) return { lista: [], total: 0 };
  const todos = productos.filter((p) => {
    const t = norm(`${p.nombre} ${p.sku} ${p.categoria || ''}`);
    return palabras.every((w) => t.includes(w));
  });
  return { lista: todos.slice(0, max), total: todos.length, todos };
}

const r1 = (n) => Math.round(n * 10) / 10;

// Filas del reporte (Excel y PDF): mismas columnas que la tabla.
export function filasReporte(filas, dias, manual = {}) {
  return filas.map((f) => ({
    sku: f.sku, nombre: f.nombre || '', ventas: f.ventas, ventas_dep: f.ventas_dep, ventas_full: f.ventas_full,
    dias_stock_dep: f.dias_stock_dep, dias_stock_full: f.dias_stock_full, dias_periodo: f.dias_periodo,
    vel_semana: r1(velSemana(f)), vel_dep: r1(velSemanaDep(f)), vel_full: r1(velSemanaFull(f)), proyeccion: proyeccion(f, dias),
    stock_deposito: Number(f.stock_deposito) || 0, stock_full: Number(f.stock_full) || 0,
    a_fabricar: manual[f.sku] ?? aFabricar(f, dias),
  }));
}
