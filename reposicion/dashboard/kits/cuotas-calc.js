// Cuentas del generador de cuotas. La usan la pantalla (kits/cuotas.html) y la función cuotas-api, que tiene una COPIA
// en supabase/functions/cuotas-api/cuotas-calc.js: si se cambia acá, copiarlo allá (un test falla si difieren).

export const OPCIONES = ['C', '3', '6', '12'];
export const NOMBRE = { C: 'Clásica', 3: '3 cuotas', 6: '6 cuotas', 9: '9 cuotas', 12: '12 cuotas' };

// Cómo se pide cada opción en Mercado Libre (6 cuotas es la Premium común, sin etiqueta).
export const EN_ML = {
  C: { listing_type_id: 'gold_special' },
  3: { listing_type_id: 'gold_pro', etiqueta: '3x_campaign' },
  6: { listing_type_id: 'gold_pro' },
  12: { listing_type_id: 'gold_pro', etiqueta: '12x_campaign' },
};

// La de 9 no se ofrece; solo sirve para sacar el precio cuando es la única que tiene el producto.
const RECARGO_9 = 27.2;

export function opcionDe(item) {
  const tags = item?.tags || [];
  if (item?.listing_type_id === 'gold_special') return 'C';
  if (item?.listing_type_id !== 'gold_pro') return null;
  return ['3', '9', '12'].find((n) => tags.includes(`${n}x_campaign`)) || '6';
}

export const recargoDe = (config, opcion) => (opcion === 'C' ? 0 : opcion === '9' ? RECARGO_9 : Number(config[`recargo_${opcion}`]));

// Precio de una opción nueva: se vuelve a la Clásica desde la publicación de origen y se le suma el recargo.
export function precioNuevo(producto, opcion, config) {
  const origen = Number((config.base === 'hoy' && producto.origen_hoy) || producto.origen_lista);
  const clasica = origen / (1 + recargoDe(config, producto.origen_opcion) / 100);
  return Math.round(clasica * (1 + recargoDe(config, opcion) / 100));
}
