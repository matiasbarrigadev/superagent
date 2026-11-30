// La cola cuando se junta trabajo (por ejemplo, al volver del límite del plan): una corrida por chat directo con todo lo
// que se acumuló, sin despertar al agente por pedidos de ok ya decididos, y primero lo que escribió un Propietario.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe } from './ayuda.mjs';

const DUENA = '5491111111111@c.us', COLAB = '5491122222222@c.us';

function montar() {
  const t = armar({ guion: () => [] });
  const duena = persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  const colab = persona(t.db, { nombre: 'Colab', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  return { t, duena, colab };
}
const pendiente = (t, chat) => t.db.prepare('SELECT COUNT(*) n FROM mensajes WHERE chat_id = ? AND procesado = 0').get(chat).n;

test('un pedido de ok que ya se decidió no despierta al agente', async () => {
  const { t, duena } = montar();
  t.db.prepare("INSERT INTO aprobaciones (id, tipo, pedida_por, detalle, estado, accion, datos, creada, ronda) VALUES ('A-1', 'conector', NULL, 'algo', 'aprobada', 'conector', '{}', 0, 1)").run();
  t.nucleo.motor.despertar({ chatId: DUENA, personaId: duena, origen: 'aprobacion:A-1', texto: '[pedido A-1] Colab necesita tu ok para esto: algo' });
  await t.avanzar(5_000);
  assert.equal(t.corridas.length, 0);
  assert.equal(pendiente(t, DUENA), 0, 'quedó marcado como visto');
  // Uno pendiente sí.
  t.db.prepare("INSERT INTO aprobaciones (id, tipo, pedida_por, detalle, estado, accion, datos, creada, ronda) VALUES ('A-2', 'conector', NULL, 'otra', 'pendiente', 'conector', '{}', 0, 1)").run();
  t.nucleo.motor.despertar({ chatId: DUENA, personaId: duena, origen: 'aprobacion:A-2', texto: '[pedido A-2] Colab necesita tu ok para esto: otra' });
  await t.avanzar(5_000);
  assert.equal(t.corridas.length, 1);
  t.limpiar();
});

test('en un chat directo, los avisos acumulados y los mensajes de la persona van en una sola corrida', async () => {
  const { t, duena } = montar();
  t.nucleo.motor.despertar({ chatId: DUENA, personaId: null, origen: 'consulta:x', texto: '[consulta de Colab] ¿puedo?' });
  t.nucleo.motor.despertar({ chatId: DUENA, personaId: duena, origen: 'autorizacion', texto: '[conector listo]' });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'hola, ¿qué hay?' });
  await t.avanzar(46_000);
  const mias = t.corridas.filter((c) => c.spec.chatId === DUENA);
  assert.equal(mias.length, 1);
  assert.match(mias[0].spec.prompt, /consulta de Colab[\s\S]*conector listo[\s\S]*qué hay/);
  assert.equal(mias[0].ctx.personaId, duena, 'corre como la persona del chat');
  t.limpiar();
});

test('si no hay lugar para todos, primero corre lo que escribió un Propietario', async () => {
  const { t } = montar();
  t.nucleo.ajustes.set('max_corridas', '1');
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'pregunta del equipo' });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'pregunta de la dueña' });
  await t.avanzar(46_000);
  const chats = t.corridas.map((c) => c.spec.chatId);
  assert.deepEqual(chats.slice(0, 2), [DUENA, COLAB]);
  t.limpiar();
});
