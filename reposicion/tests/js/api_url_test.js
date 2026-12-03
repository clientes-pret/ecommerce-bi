// deno test --allow-read reposicion/tests/js/api_url_test.js
import { apiUrl } from '../../dashboard/revendedores/api-url.js';

const html = await Deno.readTextFile(new URL('../../dashboard/armado.html', import.meta.url));
const copia = html.match(/function apiArmado\([\s\S]*?\n}\n/)[0];
const apiArmado = new Function(`${copia}; return apiArmado;`)();

const REAL = 'https://x.supabase.co/functions/v1/rev-publicar';
const pagina = (hostname, api) => ({ hostname, search: api == null ? '' : `?api=${encodeURIComponent(api)}` });
const igual = (a, b, caso) => { if (a !== b) throw new Error(`${caso}: ${a} ≠ ${b}`); };

for (const [nombre, f] of [['portal', apiUrl], ['depósito', apiArmado]]) {
  Deno.test(`${nombre}: la página publicada ignora ?api=`, () => {
    for (const api of ['https://malo.example', 'http://localhost:8000', '//malo.example']) {
      igual(f(pagina('clientes-pret.github.io', api), REAL), REAL, api);
    }
  });
  Deno.test(`${nombre}: en la compu solo se acepta un servidor de la compu`, () => {
    for (const api of ['https://malo.example', 'http://localhost@malo.example', 'http://localhost.malo.example', 'javascript:alert(1)', 'malo', '']) {
      igual(f(pagina('localhost', api), REAL), REAL, api);
    }
    igual(f(pagina('localhost', 'http://localhost:8000/'), REAL), 'http://localhost:8000', 'local');
    igual(f(pagina('127.0.0.1', 'http://127.0.0.1:8000'), REAL), 'http://127.0.0.1:8000', 'ip');
    igual(f(pagina('localhost', null), REAL), REAL, 'sin parámetro');
  });
}
