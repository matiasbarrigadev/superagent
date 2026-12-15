// Un mensaje de alguien autorizado que no se atiende deja su motivo, y el agente puede consultarlo. Además: cambiar un
// solo permiso de un rol no toca los demás (un PATCH parcial apagaba "conversar" y ese rol dejaba de ser atendido).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe, entrarComoPropietario, idRol } from './ayuda.mjs';
import { normalizar, combinar } from '../src/roles/permisos.mjs';

const G = '120363000000000077@g.us';
const COMPLETO = { conversar: true, herramientas_negocio: 'lectura_escritura', usar_web: true, iniciar_conversacion: 'con_aprobacion' };
const permisosDe = (t, id) => normalizar(t.db.prepare('SELECT permisos FROM roles WHERE id = ?').get(id).permisos);
const texto = (c, i) => JSON.stringify(c.resultados[i].r);

test('panel: cambiar un solo permiso de un rol conserva los demás', async () => {
  const t = armar();
  await entrarComoPropietario(t);
  const { id } = (await t.pedir('POST', '/api/roles', { nombre: 'Producción', permisos: COMPLETO })).json;
  const antes = permisosDe(t, id);
  assert.equal((await t.pedir('PATCH', `/api/roles/${id}`, { permisos: { iniciar_conversacion: 'directo' } })).status, 200);
  assert.deepEqual(permisosDe(t, id), { ...antes, iniciar_conversacion: 'directo' });
  // Sacar un permiso a propósito sigue funcionando, y un valor que no existe no baja nada.
  await t.pedir('PATCH', `/api/roles/${id}`, { permisos: { usar_web: false, herramientas_negocio: 'cualquiera' } });
  assert.deepEqual(permisosDe(t, id), { ...antes, iniciar_conversacion: 'directo', usar_web: false });
  t.limpiar();
});

test('lo que se aplica es lo que mostró la ficha, y la persona sigue siendo atendida', async () => {
  let rol;
  const cambio = (confirmado) => [{ herramienta: 'panel', args: { metodo: 'PATCH', ruta: `/api/roles/${rol}`, cuerpo: { permisos: { iniciar_conversacion: 'directo' } }, confirmado } }];
  const t = armar({ guion: (spec) => (spec.prompt.includes('que escriba primero') ? cambio(false) : spec.prompt.includes('sí, aplicalo') ? cambio(true) : [{ herramienta: 'responder', args: { texto: 'hola' } }]) });
  rol = Number(t.db.prepare("INSERT INTO roles (nombre, permisos) VALUES ('Producción', ?)").run(JSON.stringify(normalizar(COMPLETO))).lastInsertRowid);
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Producción' });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'que escriba primero' });
  await t.avanzar(46_000);
  assert.match(texto(t.corridas.at(-1), 0), /Después[\s\S]*Conversar con el agente: sí/);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'sí, aplicalo' });
  await t.avanzar(46_000);
  assert.equal(permisosDe(t, rol).iniciar_conversacion, 'directo');
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'hola, ¿me ayudás?' });
  await t.avanzar(46_000);
  assert.ok(t.waha.enviados.some((e) => e.chatId === '5491122222222@c.us' && e.texto === 'hola'), 'le contesta');
  t.limpiar();
});

test('paquetes: un rol existente con permisos parciales conserva lo que el paquete no nombra', () => {
  const t = armar();
  const id = Number(t.db.prepare("INSERT INTO roles (nombre, permisos) VALUES ('Producción', ?)").run(JSON.stringify(normalizar(COMPLETO))).lastInsertRowid);
  const antes = permisosDe(t, id);
  const duena = persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  t.nucleo.paquetes.importar({ superagent: 1, roles: [{ nombre: 'Producción', permisos: { iniciar_conversacion: 'directo' } }] }, { personaId: duena, permisos: t.nucleo.politica.rolDe(duena, 1).permisos });
  assert.deepEqual(permisosDe(t, id), { ...antes, iniciar_conversacion: 'directo' });
  assert.equal(combinar(null, { conversar: true }).herramientas_negocio, 'ninguna', 'un rol nuevo sigue arrancando en lo mínimo');
  t.limpiar();
});

test('cada mensaje sin atender queda con su motivo y el Propietario se lo puede preguntar al agente', async () => {
  const t = armar({
    guion: (spec) => (spec.prompt.includes('por qué no le contestaste') ? [{ herramienta: 'mensajes_sin_atender', args: {} }, { herramienta: 'mensajes_sin_atender', args: { persona: 'lucía' } }, { herramienta: 'responder', args: { texto: 'te cuento' } }]
      : spec.prompt.includes('gracias, listo') ? [{ herramienta: 'no_responder', args: { motivo: 'ya estaba resuelto' } }]
        : spec.prompt.includes('me quedo callado') ? [] : [{ herramienta: 'responder', args: { texto: 'va' } }]),
  });
  t.db.prepare("INSERT INTO roles (nombre, permisos) VALUES ('Mudo', '{}')").run();
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  persona(t.db, { nombre: 'Mateo', telefono: '5491122222222', rol: 'Mudo' });
  persona(t.db, { nombre: 'Lucía', telefono: '5491133333333', rol: 'Colaborador' });
  t.db.prepare('UPDATE personas SET alta_manual = 1').run();
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'texto-privado de Mateo' });
  await escribe(t.nucleo, { telefono: '5491133333333', texto: 'texto-privado, ¿me ayudás?', grupo: G, mencion: true });
  for (const x of ['necesito el listado', 'gracias, listo', 'me quedo callado']) { await escribe(t.nucleo, { telefono: '5491133333333', texto: x }); await t.avanzar(46_000); }
  // Grupo activo: lo que el filtro decide que no es para el agente también deja motivo.
  t.db.prepare('UPDATE chats SET activo = 1 WHERE id = ?').run(G);
  await escribe(t.nucleo, { telefono: '5491133333333', texto: 'nos vemos a las ocho', grupo: G });
  await t.avanzar(46_000);
  assert.equal(t.db.prepare("SELECT descarte FROM mensajes WHERE cuerpo = 'nos vemos a las ocho'").get().descarte, 'filtro_grupo');

  await escribe(t.nucleo, { telefono: '5491111111111', texto: '¿por qué no le contestaste al equipo?' });
  await t.avanzar(46_000);
  const c = t.corridas.at(-1), todos = texto(c, 0);
  assert.match(todos, /5 mensajes sin atender/);
  assert.match(todos, /Mateo \(Mudo\), chat directo: su rol no puede conversar/);
  assert.match(todos, /Lucía \(Colaborador\), grupo [^:]*: el chat está apagado/);
  assert.match(todos, /Lucía[^\\]*chat directo: decidió no responder: ya estaba resuelto/);
  assert.match(todos, /Lucía[^\\]*chat directo: el agente lo leyó y terminó el turno sin enviar nada/);
  assert.match(todos, /el filtro/);
  assert.doesNotMatch(todos, /texto-privado|necesito el listado/, 'sin contenido, y lo contestado no figura');
  assert.doesNotMatch(texto(c, 1), /Mateo/);
  // Solo el Propietario.
  await escribe(t.nucleo, { telefono: '5491133333333', texto: '¿y por qué no le contestaste a Mateo?' });
  await t.avanzar(46_000);
  const otra = t.corridas.at(-1);
  assert.ok(!otra.spec.herramientasGateway.includes('mensajes_sin_atender'));
  assert.doesNotMatch(texto(otra, 0), /Mudo/);
  t.limpiar();
});
