// Una respuesta escrita como texto final no le llega a nadie. responder y no_responder están siempre cargadas (sin
// buscarlas) y en todos los roles; si igual termina el turno sin usar ninguna, el gateway se lo dice y decide el agente.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe } from './ayuda.mjs';

const AVISO = /terminaste el turno sin usar/i;
const CHAT = '5491122222222@c.us';
async function caso(guion, { insistir = true, texto = '¿cuánto falta?' } = {}) {
  const t = armar({ guion });
  t.nucleo.ajustes.set('insistir_sin_respuesta', insistir ? '1' : '0');
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Colaborador' });
  await escribe(t.nucleo, { telefono: '5491122222222', texto });
  await t.avanzar(46_000);
  return { t, enviados: t.waha.enviados.filter((e) => e.chatId === CHAT).map((e) => e.texto) };
}

test('responder y no_responder llegan siempre cargadas, también para el equipo y el Propietario', async () => {
  const { t } = await caso(() => [{ herramienta: 'responder', args: { texto: 'ok' } }]);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'hola' });
  await t.avanzar(46_000);
  for (const c of t.corridas) {
    const l = t.nucleo.mcp.lista(c.ctx);
    for (const n of ['responder', 'no_responder']) assert.equal(l.find((x) => x.name === n)?._meta?.['anthropic/alwaysLoad'], true, `${n} en ${c.spec.rol.nombre}`);
    assert.ok(l.filter((x) => x._meta).every((x) => x.description.length < 4096), 'entra en el límite de las que se cargan siempre');
    assert.ok(l.some((x) => !x._meta), 'el resto se sigue buscando a pedido');
  }
  t.limpiar();
});

test('si termina sin enviar nada, se le avisa una vez y la respuesta sale', async () => {
  const { t, enviados } = await caso((spec) => (AVISO.test(spec.prompt) ? [{ herramienta: 'responder', args: { texto: 'faltan dos días' } }] : []));
  assert.deepEqual(enviados, ['faltan dos días']);
  assert.equal(t.corridas.length, 2);
  assert.equal(t.corridas[1].nueva, false, 'sigue la misma sesión');
  assert.equal(t.corridas[1].sesion, t.corridas[0].sesion);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM corridas').get().n, 1, 'es el mismo turno');
  t.limpiar();
});

test('puede decidir no responder, y no se insiste más de una vez ni cuando ya decidió', async () => {
  const a = await caso((spec) => (AVISO.test(spec.prompt) ? [{ herramienta: 'no_responder', args: { motivo: 'ya estaba contestado' } }] : []));
  assert.deepEqual(a.enviados, []);
  assert.equal(a.t.corridas[1].resultados[0].r.isError, undefined, 'la herramienta existe para el equipo');
  a.t.limpiar();
  const b = await caso(() => []);
  assert.equal(b.t.corridas.length, 2, 'una sola insistencia');
  assert.equal(b.t.db.prepare('SELECT procesado FROM mensajes').get().procesado, 1);
  b.t.limpiar();
  const c = await caso(() => [{ herramienta: 'no_responder', args: { motivo: 'no hace falta' } }]);
  assert.equal(c.t.corridas.length, 1);
  c.t.limpiar();
  const d = await caso(() => [], { insistir: false });
  assert.equal(d.t.corridas.length, 1, 'se puede apagar');
  d.t.limpiar();
});

test('si la segunda vuelta falla, el mensaje no se procesa de nuevo', async () => {
  const { t } = await caso((spec) => (AVISO.test(spec.prompt) ? { falla: 'otro' } : []));
  assert.equal(t.corridas.length, 2);
  assert.equal(t.db.prepare('SELECT estado FROM corridas').get().estado, 'ok');
  assert.equal(t.db.prepare('SELECT procesado FROM mensajes').get().procesado, 1);
  t.limpiar();
});
