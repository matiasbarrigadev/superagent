// Antes de responder, el agente ve lo último del chat (ya visto) separado de lo nuevo, con nombre y rol de cada
// remitente; y si entra algo nuevo mientras procesa, se entera antes de que salga su respuesta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe } from './ayuda.mjs';

const G = '120363000000000088@g.us';
const bloque = (prompt, tag) => (prompt.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)) ?? [])[1] ?? '';

test('chat directo: lo anterior (con la respuesta del agente) va como ya visto y lo nuevo aparte', async () => {
  const t = armar({ contextoPrevio: true, guion: () => [{ herramienta: 'responder', args: { texto: 'dale, lo armo' } }] });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'armame el presupuesto de mayo' });
  await t.avanzar(46_000);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'y sumale el flete' });
  await t.avanzar(46_000);
  const p = t.corridas.at(-1).spec.prompt;
  const previo = bloque(p, 'contexto_previo'), nuevos = bloque(p, 'mensajes');
  assert.match(previo, /Ya vistos/);
  assert.match(previo, /Dueña \(Propietario\): armame el presupuesto de mayo/);
  assert.match(previo, /\(vos\): dale, lo armo/);
  assert.match(nuevos, /Nuevos/);
  assert.match(nuevos, /Dueña \(Propietario\): y sumale el flete/);
  assert.doesNotMatch(nuevos, /presupuesto de mayo/);
  t.limpiar();
});

test('el eco de WhatsApp de lo que mandó el agente (otro id) no aparece dos veces', async () => {
  const t = armar({ contextoPrevio: true, guion: () => [{ herramienta: 'responder', args: { texto: 'dale, lo armo' } }] });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'armame el presupuesto' });
  await t.avanzar(46_000);
  t.db.prepare("INSERT INTO mensajes (session, id, chat_id, from_me, tipo, cuerpo, ts, procesado, recibido) VALUES ('default', 'true_eco_OTROID', '5491111111111@c.us', 1, 'chat', 'dale, lo armo', ?, 1, ?)").run(Math.floor(t.tiempo.t / 1000), t.tiempo.t);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'gracias' });
  await t.avanzar(46_000);
  const previo = bloque(t.corridas.at(-1).spec.prompt, 'contexto_previo');
  assert.equal(previo.split('dale, lo armo').length - 1, 1, previo);
  assert.doesNotMatch(previo, /desde el número/);
  t.limpiar();
});

test('la ventana es configurable (contexto_previos) y con 0 no hay contexto previo', async () => {
  const t = armar({ contextoPrevio: true, guion: () => [] });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  t.nucleo.ajustes.set('contexto_previos', 2);
  for (const x of ['uno', 'dos', 'tres']) { await escribe(t.nucleo, { telefono: '5491111111111', texto: x }); await t.avanzar(46_000); }
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'cuatro' });
  await t.avanzar(46_000);
  const previo = bloque(t.corridas.at(-1).spec.prompt, 'contexto_previo');
  assert.match(previo, /dos/); assert.match(previo, /tres/); assert.doesNotMatch(previo, /uno/);
  t.nucleo.ajustes.set('contexto_previos', 0);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'cinco' });
  await t.avanzar(46_000);
  assert.doesNotMatch(t.corridas.at(-1).spec.prompt, /<contexto_previo>/);
  t.limpiar();
});

test('en un grupo cada línea lleva el nombre y el rol de quien la escribió, no de quien despertó al agente', async () => {
  const t = armar({ contextoPrevio: true, guion: () => [] });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'activá este grupo', grupo: G });
  await t.avanzar(46_000);
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'yo llevo las sillas', grupo: G });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: '@agente ¿quién lleva las sillas?', grupo: G, mencion: true });
  await t.avanzar(46_000);
  const p = t.corridas.at(-1).spec.prompt;
  const todo = bloque(p, 'contexto_previo') + bloque(p, 'mensajes');
  assert.match(todo, /Mateo \(Colaborador\): yo llevo las sillas/);
  assert.match(todo, /Dueña \(Propietario\): .*¿quién lleva las sillas\?/);
  assert.doesNotMatch(todo, /Dueña \(Propietario\): yo llevo las sillas/);
  t.limpiar();
});

test('si llega un mensaje mientras procesa, responder no sale y le muestra lo nuevo; la segunda vez sí sale', async () => {
  let t;
  const resultados = [];
  t = armar({
    guion: async (spec, ctx, llamar) => {
      if (!spec.prompt.includes('pasame el total')) return;
      await escribe(t.nucleo, { telefono: '5491111111111', texto: 'ah, y en dólares' });
      resultados.push(await llamar('responder', { texto: 'El total es 100.' }));
      resultados.push(await llamar('responder', { texto: 'El total es 100 (unos 0,1 USD).' }));
    },
  });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'pasame el total' });
  await t.avanzar(46_000);
  const txt = (r) => (typeof r === 'string' ? r : JSON.stringify(r));
  assert.match(txt(resultados[0]), /No lo envié todavía[\s\S]*Dueña: ah, y en dólares/);
  assert.match(txt(resultados[1]), /Enviado/);
  const enviados = t.waha.enviados.filter((e) => e.chatId === '5491111111111@c.us').map((e) => e.texto);
  assert.ok(!enviados.includes('El total es 100.'), 'la primera versión no salió');
  assert.ok(enviados.includes('El total es 100 (unos 0,1 USD).'));
  t.limpiar();
});
