// A qué servidor le habla una página. `?api=` existe solo para probar con la función corriendo en la compu: se acepta
// únicamente si la página Y el servidor pedido son locales. En la página publicada se ignora, porque un link armado por
// otra persona se llevaría la sesión de quien lo abra (auditoría del 3/12/2026).
// armado.html tiene la misma regla copiada (no es un módulo); el test controla las dos.
const LOCALES = ['localhost', '127.0.0.1', '[::1]'];

export function apiUrl(pagina, porDefecto) {
  const pedida = new URLSearchParams(pagina.search).get('api');
  if (!pedida || !LOCALES.includes(pagina.hostname)) return porDefecto;
  try {
    const u = new URL(pedida);
    if (!['http:', 'https:'].includes(u.protocol) || !LOCALES.includes(u.hostname)) return porDefecto;
    return u.href.replace(/\/+$/, '');
  } catch {
    return porDefecto;
  }
}
