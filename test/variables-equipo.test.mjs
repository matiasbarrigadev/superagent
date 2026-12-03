// Variables "también en grupos y trabajos": el Propietario habilita un token acotado para que el agente lo use cuando
// él se lo pide fuera de su charla (en un grupo o en un trabajo en segundo plano). Nadie más lo activa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe, entrarComoPropietario } from './ayuda.mjs';

const G = '120363000000000088@g.us';

function montar(guion = () => []) {
  const t = armar({ guion });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Ana', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  t.db.prepare("INSERT INTO chats (id, tipo, cliente_id, activo, nombre, creado) VALUES (?, 'grupo', 1, 1, 'Equipo', 0)").run(G);
  t.nucleo.entorno.guardar('GH_TOKEN', 'github_pat_acotado', { alcance: 'equipo' });
  t.nucleo.entorno.guardar('STRIPE_SECRET', 'sk_solo_mio');
  return t;
}

test('en un grupo: lo que pide el Propietario lleva todo su entorno; lo que pide otro, ninguna variable', async () => {
  const t = montar();
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'publicá lo aprobado', grupo: G, mencion: true });
  await t.avanzar(46_000);
  const suya = t.corridas.at(-1);
  assert.equal(suya.spec.completo, true);
  assert.deepEqual(Object.keys(suya.spec.entornoExtra).sort(), ['GH_TOKEN', 'IS_SANDBOX', 'STRIPE_SECRET']);
  assert.ok(!suya.spec.prompt.includes('github_pat_acotado'), 'el valor no entra al prompt');
  const n = t.corridas.length;
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'agente, publicá esto', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.ok(t.corridas.length > n);
  const deAna = t.corridas.at(-1);
  assert.equal(deAna.spec.entornoExtra, null);
  assert.doesNotMatch(deAna.spec.prompt, /GH_TOKEN/);
  t.limpiar();
});

test('un trabajo que pidió el Propietario hereda todo su entorno, como su charla', async () => {
  const t = montar((spec) => (spec.prompt.includes('subí el cambio')
    ? [{ herramienta: 'delegar_trabajo', args: { descripcion: 'Hacer push del cambio aprobado al repo' } }, { herramienta: 'responder', args: { texto: 'Lo dejo andando.' } }] : []));
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'subí el cambio' });
  await t.avanzar(46_000);
  const charla = t.corridas.find((c) => c.spec.tipo !== 'trabajo');
  assert.deepEqual(Object.keys(charla.spec.entornoExtra).sort(), ['GH_TOKEN', 'IS_SANDBOX', 'STRIPE_SECRET']);
  const trabajo = t.corridas.find((c) => c.spec.tipo === 'trabajo');
  assert.ok(trabajo, 'corrió el trabajo');
  assert.deepEqual(Object.keys(trabajo.spec.entornoExtra).sort(), ['GH_TOKEN', 'IS_SANDBOX', 'STRIPE_SECRET']);
  assert.ok(!trabajo.spec.prompt.includes('github_pat_acotado'), 'el valor no entra al prompt');
  t.limpiar();
});

test('panel: el alcance se ve, se cambia sin volver a cargar el valor y el pedido del agente lo sugiere', async () => {
  const t = armar({ guion: (spec) => (spec.prompt.includes('conectá vercel')
    ? [{ herramienta: 'pedir_variable', args: { nombre: 'VERCEL_TOKEN', para: 'Desplegar lo que aprueba el grupo', alcance: 'equipo' } }] : []) });
  const yo = await entrarComoPropietario(t);
  t.db.prepare('UPDATE personas SET telefono = ?, verificada = 1 WHERE id = ?').run('5491111111111', yo);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'conectá vercel' });
  await t.avanzar(47_000);
  const pedido = /pedido=([\w-]+)/.exec(t.waha.enviados.find((e) => e.texto.includes('VERCEL_TOKEN')).texto)[1];
  assert.equal((await t.pedir('GET', `/api/entorno/pedido/${pedido}`)).json.alcance, 'equipo');
  assert.equal((await t.pedir('POST', '/api/entorno', { pedido, valor: 'vtok', alcance: 'equipo' })).status, 200);
  const lista = async () => (await t.pedir('GET', '/api/entorno')).json.variables;
  assert.equal((await lista())[0].alcance, 'equipo');
  assert.equal((await t.pedir('PATCH', '/api/entorno/VERCEL_TOKEN', { alcance: 'propietario' })).status, 200);
  assert.equal((await lista())[0].alcance, 'propietario');
  assert.equal(t.nucleo.entorno.valor('VERCEL_TOKEN'), 'vtok', 'el valor no cambia');
  assert.deepEqual(t.nucleo.entorno.variables({ alcance: 'equipo' }), {});
  // Volver a cargar el valor sin decir el alcance conserva el que tenía.
  t.nucleo.entorno.cambiarAlcance('VERCEL_TOKEN', 'equipo');
  t.nucleo.entorno.guardar('VERCEL_TOKEN', 'vtok2');
  assert.deepEqual(t.nucleo.entorno.variables({ alcance: 'equipo' }), { VERCEL_TOKEN: 'vtok2' });
  assert.equal((await t.pedir('PATCH', '/api/entorno/VERCEL_TOKEN', { alcance: 'todos' })).status, 400);
  t.limpiar();
});
