// Seguridad de la cuenta de WhatsApp: nada sale en ráfaga a varios destinatarios ni con el mismo texto exacto,
// y los avisos internos (como el de la cuota de Claude) van a un solo Propietario y no se repiten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe, silencio } from './ayuda.mjs';
import { abrirBase } from '../src/db/index.mjs';
import { crearAjustes } from '../src/util.mjs';
import { crearSalida, pausaEntreDestinatarios, CADENCIA_MINIMA_MS } from '../src/wa/salida.mjs';

/** Azar determinista para que el test no dependa de la suerte. */
function azarFijo(valores = [0.1, 0.8, 0.35, 0.95, 0.5, 0.2, 0.65]) {
  let i = 0;
  return () => valores[i++ % valores.length];
}

function salidaDePrueba({ azar = azarFijo() } = {}) {
  const db = abrirBase(':memory:');
  const ajustes = crearAjustes(db);
  ajustes.set('escritura_humana', '0');
  const reloj = { t: 50_000_000 };
  const enviados = [];
  const salida = crearSalida({ db, ajustes, azar, reloj: () => reloj.t, log: silencio,
    waha: { enviarTexto: async (chatId, texto) => { enviados.push({ chatId, texto, t: reloj.t }); return `w${enviados.length}`; } } });
  return { db, ajustes, reloj, enviados, salida };
}

async function correrMinutos(s, minutos) {
  for (let i = 0; i < minutos * 12; i++) { s.reloj.t += 5_000; await s.salida.procesar(); }
}

test('la pausa entre destinatarios es de 60 a 150 s y nunca baja de 60, aunque se configure menos', () => {
  const db = abrirBase(':memory:');
  const ajustes = crearAjustes(db);
  assert.equal(pausaEntreDestinatarios(ajustes, () => 0), 60_000);
  assert.equal(pausaEntreDestinatarios(ajustes, () => 1), 150_000);
  ajustes.set('cadencia_min_seg', 5);
  ajustes.set('cadencia_max_seg', 5);
  assert.ok(pausaEntreDestinatarios(ajustes, () => 0) >= CADENCIA_MINIMA_MS);
});

test('el mismo aviso a 5 personas: sale espaciado (≥ 60 s, intervalos distintos) y con textos distintos', async () => {
  const s = salidaDePrueba();
  const nombres = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eva'];
  nombres.forEach((n, i) => s.db.prepare("INSERT INTO personas (nombre, telefono, activa, creada) VALUES (?, ?, 1, 0)").run(n, `54911000000${i}`));
  for (let i = 0; i < 5; i++) s.salida.encolar({ chatId: `54911000000${i}@c.us`, texto: 'La cuota de Claude está por agotarse.', origen: 'aviso:1' });
  await s.salida.procesar();
  assert.equal(s.enviados.length, 1, 'en el mismo segundo sale uno solo');
  await correrMinutos(s, 15);
  assert.equal(s.enviados.length, 5);
  const huecos = s.enviados.slice(1).map((e, i) => e.t - s.enviados[i].t);
  for (const h of huecos) assert.ok(h >= 60_000, `hueco de ${h} ms`);
  assert.ok(new Set(huecos).size > 1, `los intervalos no son exactos: ${huecos.join(', ')}`);
  const textos = s.enviados.map((e) => e.texto);
  assert.equal(new Set(textos).size, 5, textos.join(' | '));
  // Cada repetición lleva el nombre de quien la recibe.
  s.enviados.slice(1).forEach((e) => {
    const n = nombres[Number(e.chatId.slice(11, 12))];
    assert.match(e.texto, new RegExp(n), e.texto);
  });
});

test('responder en una charla activa no espera la cadencia, aunque recién haya salido un aviso a otro', async () => {
  const s = salidaDePrueba();
  s.salida.encolar({ chatId: '5491100000001@c.us', texto: 'aviso', origen: 'aviso:1' });
  await s.salida.procesar();
  s.db.prepare("INSERT INTO mensajes (session, id, chat_id, from_me, tipo, cuerpo, ts, procesado, recibido) VALUES ('default', 'x1', '5491100000002@c.us', 0, 'chat', 'hola', 1, 1, ?)").run(s.reloj.t);
  s.salida.encolar({ chatId: '5491100000002@c.us', texto: 'te respondo', origen: 'responder' });
  s.reloj.t += 1_000;
  await s.salida.procesar();
  assert.deepEqual(s.enviados.map((e) => e.texto), ['aviso', 'te respondo']);
});

test('el agente escribiéndole a varios (sin que le hayan escrito) también sale espaciado', async () => {
  const s = salidaDePrueba();
  for (let i = 0; i < 3; i++) s.salida.encolar({ chatId: `5491120000000${i}@c.us`, texto: `Hola persona ${i}, ¿cómo va?`, origen: 'iniciar_conversacion' });
  await s.salida.procesar();
  assert.equal(s.enviados.length, 1);
  await correrMinutos(s, 6);
  assert.equal(s.enviados.length, 3);
  assert.ok(s.enviados[2].t - s.enviados[1].t >= 60_000);
});

function cuatroPropietarios(t) {
  return ['Uno', 'Dos', 'Tres', 'Cuatro'].map((n, i) => persona(t.db, { nombre: n, telefono: `549111111111${i}`, rol: 'Propietario', verificada: 1 }));
}
const avisosA = (t, tel) => t.waha.enviados.filter((e) => e.chatId === `${tel}@c.us`);

test('aviso de cuota: va a un solo Propietario (el principal) y no se repite en el siguiente episodio', async () => {
  let falla = 'limite';
  const t = armar({ guion: (spec) => (falla ? { falla } : [{ herramienta: 'responder', args: { texto: 'hola' } }]) });
  cuatroPropietarios(t);
  await escribe(t.nucleo, { telefono: '5491177777777', texto: 'hola' });
  await t.avanzar(46_000);
  await t.avanzar(5 * 60_000);
  assert.equal(avisosA(t, '5491111111110').length, 1, 'al principal le llega');
  for (const i of [1, 2, 3]) assert.equal(avisosA(t, `549111111111${i}`).length, 0, 'a los demás no');
  // Claude vuelve y se cae otra vez enseguida: el mismo aviso no sale de nuevo por WhatsApp (sí queda en el panel).
  falla = null;
  await t.avanzar(16 * 60_000);
  falla = 'limite';
  await escribe(t.nucleo, { telefono: '5491177777777', texto: 'otra' });
  await t.avanzar(46_000);
  await t.avanzar(5 * 60_000);
  assert.equal(avisosA(t, '5491111111110').length, 1, 'deduplicado');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM avisos WHERE texto LIKE '%límite del plan%'").get().n, 2);
  t.limpiar();
});

test('con avisos_destino = todos: cada Propietario recibe su versión, con su nombre y espaciadas', async () => {
  const t = armar({ guion: () => [] });
  cuatroPropietarios(t);
  t.nucleo.ajustes.set('avisos_destino', 'todos');
  t.nucleo.ajustes.set('escritura_humana', '0');
  t.nucleo.avisos.alPropietario('Aviso de Superagent: Claude no está respondiendo porque se alcanzó el límite del plan.', { tipo: 'error' });
  await t.avanzar(0);
  for (let i = 0; i < 12; i++) await t.avanzar(60_000);
  const llegaron = t.waha.enviados.filter((e) => /límite del plan/.test(e.texto));
  assert.equal(llegaron.length, 4);
  assert.equal(new Set(llegaron.map((e) => e.texto)).size, 4);
  ['Uno', 'Dos', 'Tres', 'Cuatro'].forEach((n, i) => assert.match(avisosA(t, `549111111111${i}`)[0].texto, new RegExp(n)));
  const horas = t.db.prepare("SELECT enviado FROM salida WHERE origen LIKE 'aviso:%' AND estado = 'enviado' ORDER BY enviado").all().map((r) => r.enviado);
  for (let i = 1; i < horas.length; i++) assert.ok(horas[i] - horas[i - 1] >= 60_000, `hueco ${horas[i] - horas[i - 1]}`);
  t.limpiar();
});
