// deno test reposicion/tests/fab_calc_test.js
import { assertEquals } from 'jsr:@std/assert@1';
import { velDia, velSemana, velSemanaDep, velSemanaFull, proyeccion, aFabricar, avisos, buscar, filasReporte } from '../dashboard/fabricacion/fab-calc.js';

// 40 de depósito en 20 días con stock (2/día) + 30 de Full en 30 días (1/día) = 3/día.
const f = { sku: 'A', nombre: 'Almohada', ventas: 70, ventas_dep: 40, ventas_full: 30, dias_stock: 30, dias_stock_dep: 20,
  dias_stock_full: 30, dias_periodo: 60, stock_deposito: 10, stock_full: 5, primera_venta: '2026-01-01' };

Deno.test('la velocidad es depósito + Full, cada una sobre sus días con stock', () => {
  assertEquals(velSemanaDep(f), 14);
  assertEquals(velSemanaFull(f), 7);
  assertEquals(velDia(f), 3);
  assertEquals(velSemana(f), 21);
});

Deno.test('proyección y a fabricar descuentan el stock de hoy (depósito + Full)', () => {
  assertEquals(proyeccion(f, 30), 90);
  assertEquals(aFabricar(f, 30), 75);
  assertEquals(aFabricar(f, 4), 0); // nunca negativo
});

Deno.test('sin días con stock no divide por cero', () => {
  const g = { ...f, ventas: 0, ventas_dep: 0, ventas_full: 0, dias_stock: 0, dias_stock_dep: 0, dias_stock_full: 0 };
  assertEquals(velDia(g), 0);
  assertEquals(aFabricar(g, 60), 0);
  assertEquals(avisos(g, 60), ['Sin stock en todo el período: probá con más días']);
  assertEquals(avisos({ ...g, dias_stock: 40 }, 60), ['Sin ventas en el período']);
  // Ventas de Full con 0 días de Full (dato raro): no explota, esa parte vale 0.
  assertEquals(velSemanaFull({ ...f, dias_stock_full: 0 }), 0);
});

Deno.test('avisa pocos días con stock por lugar y producto nuevo', () => {
  assertEquals(avisos({ ...f, dias_stock_dep: 5, dias_periodo: 20, primera_venta: '2026-11-20' }, 60),
    ['Depósito: solo 5 días con stock, el número puede salir alto', 'Vende desde el 20/11/2026: se mide desde ahí']);
  assertEquals(avisos({ ...f, ventas_full: 0, dias_stock_full: 0 }, 60), []); // sin ventas en Full no avisa
  assertEquals(avisos(f, 60), []);
});

Deno.test('buscar: todas las palabras, sin tildes', () => {
  const ps = [{ sku: 'PRET-BO1', nombre: 'Cortina Black Out', categoria: 'Cortinas' }, { sku: 'ALM', nombre: 'Almohada Básica', categoria: 'Dormitorio' }];
  assertEquals(buscar(ps, 'basica alm').lista.map((p) => p.sku), ['ALM']);
  assertEquals(buscar(ps, 'black cortina').total, 1);
  assertEquals(buscar(ps, '  ').total, 0);
});

Deno.test('el reporte trae las dos velocidades y usa lo corregido a mano', () => {
  const [r] = filasReporte([f], 30, { A: 100 });
  assertEquals(r.a_fabricar, 100);
  assertEquals([r.vel_semana, r.vel_dep, r.vel_full], [21, 14, 7]);
  assertEquals(filasReporte([f], 30)[0].a_fabricar, 75);
});
