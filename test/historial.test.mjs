// ampliar_contexto y buscar_mensajes: el agente trae más historial cuando le hace falta, y el gateway decide qué chats
// puede ver cada uno.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe } from './ayuda.mjs';
import { sinAcentos } from '../src/mcp/historial.mjs';

const G = '120363000000000099@g.us';
const G2 = '120363000000000098@g.us';
const txt = (r) => (typeof r === 'string' ? r : JSON.stringify(r));

/** Arma un núcleo cuyo agente, al ver `disparador`, llama a las herramientas pedidas y guarda los resultados. */
function conLlamadas(disparador, llamadas) {
  const res = [];
  const t = armar({
    guion: async (spec, ctx, llamar) => {
      if (!spec.prompt.includes(disparador)) return;
      for (const [h, a] of llamadas) {
        try { const r = await llamar(h, a); res.push(`${r?.isError ? 'ERROR ' : ''}${txt(r)}`); } catch (e) { res.push(`ERROR ${e.message}`); }
      }
    },
  });
  return { t, res };
}

test('sinAcentos: ignora acentos y mayúsculas', () => {
  assert.equal(sinAcentos('Café CON Leché'), 'cafe con leche');
});

test('ampliar_contexto trae lo anterior con hora, nombre, rol y M-n; antes_de sigue hacia atrás', async () => {
  const { t, res } = conLlamadas('¿qué te había dicho?', [['ampliar_contexto', { n: 2 }], ['ampliar_contexto', { n: 50, antes_de: 'M-2' }]]);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  for (const x of ['el proveedor es el de Córdoba', 'pedí 40 cajas', 'y que lleguen el martes']) {
    await escribe(t.nucleo, { telefono: '5491111111111', texto: x });
    await t.avanzar(46_000);
  }
  await escribe(t.nucleo, { telefono: '5491111111111', texto: '¿qué te había dicho?' });
  await t.avanzar(46_000);
  assert.match(res[0], /Historial: 2 mensajes/);
  assert.match(res[0], /\[\d+\/\d+,? \d\d:\d\d · M-3\] Dueña \(Propietario\): y que lleguen el martes/);
  assert.doesNotMatch(res[0], /Córdoba/);
  assert.match(res[1], /M-1\] Dueña \(Propietario\): el proveedor es el de Córdoba/);
  assert.doesNotMatch(res[1], /40 cajas/);
  t.limpiar();
});

test('buscar_mensajes: por palabras sin acentos, por fecha y alrededor de un resultado', async () => {
  const { t, res } = conLlamadas('buscá lo del café', [
    ['buscar_mensajes', { texto: 'CAFE cordoba' }],
    ['buscar_mensajes', { alrededor: 'M-2' }],
    ['buscar_mensajes', { desde: '2099-01-01' }],
    ['buscar_mensajes', {}],
  ]);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  for (const x of ['hola', 'el café de Córdoba está bueno', 'pedí más azúcar']) {
    await escribe(t.nucleo, { telefono: '5491111111111', texto: x });
    await t.avanzar(46_000);
  }
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'buscá lo del café' });
  await t.avanzar(46_000);
  assert.match(res[0], /1 resultado/);
  assert.match(res[0], /M-2\] Dueña \(Propietario\): el café de Córdoba/);
  assert.match(res[1], /hola[\s\S]*café de Córdoba[\s\S]*azúcar/);
  assert.match(res[2], /No encontré/);
  assert.match(res[3], /ERROR/);
  t.limpiar();
});

test('permisos: otro chat solo el Propietario; un Colaborador en su charla y un Tercero, solo la suya', async () => {
  const { t, res } = conLlamadas('busca en otro', [['buscar_mensajes', { texto: 'secreto', chat: '5491133333333@c.us' }], ['buscar_mensajes', { texto: 'secreto', chat: 'todos' }]]);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  persona(t.db, { nombre: 'Lucía', telefono: '5491133333333', rol: 'Colaborador', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491133333333', texto: 'el código secreto es 1234' });
  await t.avanzar(46_000);
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'busca en otro' });
  await t.avanzar(46_000);
  assert.match(res[0], /ERROR.*Propietario/);
  assert.match(res[1], /No encontré/, 'con "todos", un Colaborador en su charla solo ve la suya');
  await escribe(t.nucleo, { telefono: '5491199999999', texto: 'busca en otro' });
  await t.avanzar(46_000);
  assert.match(res[2], /ERROR.*esta conversación/, 'un Tercero no busca en otros chats');
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'busca en otro' });
  await t.avanzar(46_000);
  assert.match(res[4], /código secreto es 1234/);
  assert.match(res[5], /código secreto es 1234/);
  t.limpiar();
});

test('grupos: con cliente busca en los chats de ese cliente; sin cliente, solo en ese grupo', async () => {
  const { t, res } = conLlamadas('@agente busca la entrega', [['buscar_mensajes', { texto: 'entrega', chat: 'todos' }], ['buscar_mensajes', { texto: 'entrega', chat: G2 }]]);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  for (const g of [G, G2]) {
    await escribe(t.nucleo, { telefono: '5491111111111', texto: 'activá este grupo', grupo: g });
    await t.avanzar(0);
  }
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'la entrega es el viernes', grupo: G2 });
  await t.avanzar(46_000);
  // Sin cliente asignado (equipo interno): solo este grupo.
  await escribe(t.nucleo, { telefono: '5491122222222', texto: '@agente busca la entrega', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.match(res[0], /No encontré/);
  assert.match(res[1], /ERROR/);
  // Los dos grupos del mismo cliente: puede buscar en el otro.
  const cli = Number(t.db.prepare("INSERT INTO clientes (nombre, tipo) VALUES ('Cliente Uno', 'cliente')").run().lastInsertRowid);
  t.db.prepare('UPDATE chats SET cliente_id = ? WHERE id IN (?, ?)').run(cli, G, G2);
  t.db.prepare('INSERT OR IGNORE INTO persona_cliente (persona_id, cliente_id, rol_id) SELECT id, ?, rol_id FROM personas').run(cli);
  await escribe(t.nucleo, { telefono: '5491122222222', texto: '@agente busca la entrega', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.match(res[2], /la entrega es el viernes/);
  assert.match(res[3], /la entrega es el viernes/);
  t.limpiar();
});
