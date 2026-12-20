// Renovación de la autorización de un conector: permiso revocado, token rechazado sin vencimiento declarado, una
// acción sin permiso y varias llamadas a la vez con el token vencido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar } from './ayuda.mjs';
import { crearConectores } from '../src/conectores/servicio.mjs';

const BASE = 'https://proveedor.test';
const HORA = 3600_000;

/** Proveedor con token de renovación de un solo uso (rota en cada renovación). */
async function conectado({ vence = 3600 } = {}) {
  const p = { acceso: 'a-1', renovacion: 'r-1', n: 1, renovaciones: 0, usos: [], fallaToken: null, alUsar: null, alRenovar: null };
  const json = (d, status = 200, headers = {}) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const fetchFalso = async (url, o = {}) => {
    const ruta = new URL(String(url)).pathname;
    if (ruta === '/.well-known/oauth-protected-resource/mcp') return json({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    if (ruta === '/.well-known/oauth-authorization-server') return json({ issuer: BASE, authorization_endpoint: `${BASE}/authorize`, token_endpoint: `${BASE}/token`, registration_endpoint: `${BASE}/register` });
    if (ruta === '/register') return json({ client_id: 'c-1' });
    if (ruta === '/token') {
      const f = new URLSearchParams(o.body);
      if (f.get('grant_type') === 'refresh_token') {
        p.renovaciones++;
        await new Promise((r) => setImmediate(r));
        await p.alRenovar?.();
        if (p.fallaToken) return json(p.fallaToken.cuerpo ?? {}, p.fallaToken.status);
        if (f.get('refresh_token') !== p.renovacion) return json({ error: 'invalid_grant' }, 400);
        p.n++;
        p.acceso = `a-${p.n}`; p.renovacion = `r-${p.n}`;
      }
      return json({ access_token: p.acceso, refresh_token: p.renovacion, ...(vence ? { expires_in: vence } : {}) });
    }
    if (ruta !== '/mcp') return json({}, 404);
    if (o.headers?.Authorization !== `Bearer ${p.acceso}`) return json({}, 401);
    const m = JSON.parse(o.body);
    if (m.id === undefined) return new Response(null, { status: 202 });
    if (m.method === 'tools/list') return json({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'escribir', inputSchema: { type: 'object' } }] } });
    if (m.method === 'tools/call') {
      const r = p.alUsar?.(m.params);
      if (r) return json({}, r.status, r.headers);
      p.usos.push(m.params.name);
      return json({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
    return json({ jsonrpc: '2.0', id: m.id, result: {} });
  };
  const t = armar({ guion: () => [] });
  let ahora = Date.now();
  const caidas = [];
  const con = crearConectores({ db: t.db, config: t.config ?? { publicUrl: 'https://sa.test', sessionSecret: 'secreto-de-prueba-de-32-caracteres!!' }, salida: { encolar() {}, procesar: async () => {} }, alCaer: (c) => caidas.push(c.id), fetch: fetchFalso, reloj: () => ahora });
  const id = con.crear({ nombre: 'Agenda', url: `${BASE}/mcp` });
  const autorizar = async () => con.callback(new URL(await con.autorizar(id)).searchParams.get('state'), 'codigo');
  await autorizar();
  const estado = () => con.obtener(id).estado;
  assert.equal(estado(), 'activa');
  return { t, p, con, id, caidas, estado, autorizar, pasar: (ms) => { ahora += ms; } };
}

test('si el servicio revocó la renovación, el conector queda con error y se avisa una sola vez', async () => {
  const x = await conectado();
  x.p.renovacion = 'revocado';
  x.pasar(2 * HORA);
  const r = await Promise.allSettled([1, 2, 3].map(() => x.con.llamar(x.id, 'escribir', {})));
  assert.ok(r.every((y) => y.status === 'rejected' && y.reason.sinAutorizar));
  assert.equal(x.estado(), 'error');
  assert.deepEqual(x.caidas, [x.id]);
  x.t.limpiar();
});

test('un rechazo de renovación contestado con 200 también cuenta como revocado', async () => {
  const x = await conectado();
  x.p.fallaToken = { status: 200, cuerpo: { error: 'bad_refresh_token' } };
  x.pasar(2 * HORA);
  await assert.rejects(x.con.llamar(x.id, 'escribir', {}), /ya no acepta renovar/);
  assert.equal(x.estado(), 'error');
  x.t.limpiar();
});

test('una falla pasajera al renovar no da por caído el conector, y con el token vigente la llamada sale igual', async () => {
  const x = await conectado();
  x.p.fallaToken = { status: 503 };
  x.pasar(HORA - 30_000);
  assert.equal((await x.con.llamar(x.id, 'escribir', {})).texto, 'ok');
  x.pasar(HORA);
  await assert.rejects(x.con.llamar(x.id, 'escribir', {}), /por ahora/);
  assert.equal(x.estado(), 'activa');
  x.p.fallaToken = null;
  assert.equal((await x.con.llamar(x.id, 'escribir', {})).texto, 'ok');
  assert.deepEqual(x.caidas, []);
  x.t.limpiar();
});

test('un 401 sin vencimiento declarado renueva y reintenta una vez, sin repetir la acción', async () => {
  const x = await conectado({ vence: null });
  x.p.acceso = 'vencido-del-lado-del-servicio';
  assert.equal((await x.con.llamar(x.id, 'escribir', {})).texto, 'ok');
  assert.equal(x.p.renovaciones, 1);
  assert.deepEqual(x.p.usos, ['escribir']);
  assert.equal(x.estado(), 'activa');
  x.t.limpiar();
});

test('si tras renovar sigue el 401, no insiste: queda con error', async () => {
  const x = await conectado();
  x.p.alUsar = () => ({ status: 401 });
  await assert.rejects(x.con.llamar(x.id, 'escribir', {}), /rechazó la autorización/);
  assert.equal(x.p.renovaciones, 1);
  assert.equal(x.estado(), 'error');
  assert.deepEqual(x.caidas, [x.id]);
  x.t.limpiar();
});

test('un 403 en una acción no tira el conector; si el servicio dice que el token no sirve, se renueva', async () => {
  const x = await conectado();
  x.p.alUsar = ({ name }) => (name === 'borrar' ? { status: 403 } : null);
  await assert.rejects(x.con.llamar(x.id, 'borrar', {}), /no tiene permiso/);
  assert.equal(x.estado(), 'activa');
  assert.equal(x.p.renovaciones, 0);
  assert.equal((await x.con.llamar(x.id, 'escribir', {})).texto, 'ok');
  x.p.alUsar = () => (x.p.acceso === 'a-1' ? { status: 403, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } } : null);
  assert.equal((await x.con.llamar(x.id, 'escribir', {})).texto, 'ok');
  assert.equal(x.p.renovaciones, 1);
  assert.deepEqual(x.caidas, []);
  x.t.limpiar();
});

test('varias llamadas a la vez con el token vencido lo renuevan una sola vez', async () => {
  for (const vence of [3600, null]) {
    const x = await conectado({ vence });
    if (vence) x.pasar(2 * HORA); else x.p.acceso = 'vencido-del-lado-del-servicio';
    const r = await Promise.all([1, 2, 3, 4].map(() => x.con.llamar(x.id, 'escribir', {})));
    assert.deepEqual(r.map((y) => y.texto), ['ok', 'ok', 'ok', 'ok']);
    assert.equal(x.p.renovaciones, 1);
    assert.equal(x.estado(), 'activa');
    x.t.limpiar();
  }
});

test('una renovación en curso no pisa una autorización nueva', async () => {
  const x = await conectado();
  x.pasar(2 * HORA);
  let link;
  x.p.alRenovar = async () => { x.p.alRenovar = null; link = await x.con.autorizar(x.id); };
  await x.con.llamar(x.id, 'escribir', {});
  await x.con.callback(new URL(link).searchParams.get('state'), 'codigo');
  assert.equal(x.estado(), 'activa');
  x.t.limpiar();
});
