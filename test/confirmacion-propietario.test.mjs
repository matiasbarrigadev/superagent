// Con un Propietario el agente hace casi todo en el momento. Lo delicado (decidir pedidos, cambiar lo que puede hacer
// una persona, mandar cosas a otros) espera un sí suyo, posterior, y no hay otra herramienta para esquivarlo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe, idRol } from './ayuda.mjs';
import { rutaLimpia } from '../src/mcp/herramientas.mjs';

const DUENA = '5491111111111', COLAB = '5491122222222';
const panel = (metodo, ruta, cuerpo, confirmado) => ({ herramienta: 'panel', args: { metodo, ruta, ...(cuerpo ? { cuerpo } : {}), ...(confirmado ? { confirmado } : {}) } });

function mundo(guiones, extra = {}) {
  const t = armar({ guion: (spec) => { for (const [k, v] of Object.entries(guiones)) if (spec.prompt.includes(k)) return typeof v === 'function' ? v(t) : v; return []; }, ...extra });
  t.duena = persona(t.db, { nombre: 'Dueña', telefono: DUENA, rol: 'Propietario', verificada: 1 });
  t.colab = persona(t.db, { nombre: 'Colab', telefono: COLAB, rol: 'Colaborador' });
  t.dice = async (texto) => { t.tiempo.t += 1000; await escribe(t.nucleo, { telefono: DUENA, texto }); await t.avanzar(46_000); return t.corridas.at(-1).resultados.map((x) => x.r.content[0].text); };
  t.rolDe = (id) => t.db.prepare('SELECT r.nombre FROM personas p JOIN roles r ON r.id = p.rol_id WHERE p.id = ?').get(id).nombre;
  return t;
}

test('la ruta se mira como la va a leer quien la recibe', () => {
  assert.equal(rutaLimpia('/api/%61probaciones/A-1?x=%20').camino, '/api/aprobaciones/A-1');
  assert.equal(rutaLimpia('/api/{session}/chats/1%40c.us').camino, '/api/{session}/chats/1@c.us');
  for (const r of ['/api/./auth/login', '/api/x/../auth', '/api/%2e/auth', '/api//auth', '/api/%2561', '/api/a%2F..%2Fauth', '/api/a\\b', '/api/a#b', '/api/%E0', '/otra', '', null]) assert.equal(rutaLimpia(r), null, String(r));
});

test('el agente no decide pedidos ni propuestas por el panel, se escriba como se escriba la ruta', async () => {
  const rutas = ['/api/aprobaciones/A-1/aprobar', '/api/%61probaciones/A-1/aprobar', '/api/aprobaciones/A-1/%61probar', '/api/./aprobaciones/A-1/aprobar', '/api//aprobaciones/A-1/aprobar', '/api/APROBACIONES/A-1/aprobar', '/api/aprobaciones/A-1/rechazar', '/api/propuestas/1/confirmar'];
  const t = mundo({ revisá: () => rutas.map((r) => panel('POST', r, {})), 'qué hay': [panel('GET', '/api/aprobaciones?estado=pendiente')] });
  t.nucleo.aprobaciones.pedir({ tipo: 'iniciar_conversacion', accion: 'enviar', pedidaPor: t.colab, detalle: 'escribirle a alguien', datos: { chatId: '5491133333333@c.us', texto: 'hola' }, avisar: false });
  for (const [i, x] of (await t.dice('revisá los pedidos')).entries()) assert.doesNotMatch(x, /^HTTP/, rutas[i]);
  assert.equal(t.nucleo.aprobaciones.obtener('A-1').estado, 'pendiente');
  assert.match((await t.dice('qué hay pendiente'))[0], /^HTTP 200[\s\S]*A-1/, 'leerlos sí');
  // Lo de la cuenta de cada uno tampoco, con otra forma de escribir la ruta.
  const t2 = mundo({ entrá: ['/api/./auth/login', '/api/%61uth/login'].map((r) => panel('POST', r, {})) });
  for (const x of await t2.dice('entrá')) assert.doesNotMatch(x, /^HTTP/);
  t.limpiar(); t2.limpiar();
});

test('cambiar el rol, dar de baja o unir fichas: ficha, y se aplica con un sí posterior', async () => {
  const cambio = (t, c) => panel('PATCH', `/api/personas/${t.colab}`, { rolId: idRol(t.db, 'Propietario') }, c);
  const t = mundo({ 'cambiale': (t) => [cambio(t), cambio(t, true)], 'sí, cambialo': (t) => [cambio(t, true)], 'solo el nombre': (t) => [panel('PATCH', `/api/personas/${t.colab}`, { nombre: 'Otro Nombre' })],
    'dale de baja': (t) => [panel('DELETE', `/api/personas/${t.colab}`)], unilas: (t) => [panel('POST', `/api/personas/${t.colab}/fusionar`, { con: 99 })], 'en el cliente': (t) => [panel('POST', '/api/clientes/1/roles', { personaId: t.colab, rolId: idRol(t.db, 'Propietario') })] });
  let r = await t.dice('cambiale el rol');
  assert.match(r[0], /Todavía no se aplicó[\s\S]*Colab \(rol "Colaborador"\) pasa al rol "Propietario"/);
  assert.match(r[1], /todavía no vio la ficha/);
  // Un aviso del sistema despierta al agente: no es un sí.
  t.tiempo.t += 1000;
  t.nucleo.motor.despertar({ chatId: `${DUENA}@c.us`, personaId: t.duena, texto: 'sí, cambialo', origen: 'prueba' });
  await t.avanzar(46_000);
  assert.match(t.corridas.at(-1).resultados[0].r.content[0].text, /todavía no vio la ficha/);
  assert.equal(t.rolDe(t.colab), 'Colaborador');
  for (const x of ['dale de baja', 'unilas', 'en el cliente']) assert.match((await t.dice(x))[0], /Todavía no se aplicó/, x);
  assert.equal(t.db.prepare('SELECT activa FROM personas WHERE id = ?').get(t.colab).activa, 1);
  assert.match((await t.dice('solo el nombre'))[0], /^HTTP 200/, 'lo que no cambia permisos, directo');
  assert.match((await t.dice('sí, cambialo'))[0], /^HTTP 200/);
  assert.equal(t.rolDe(t.colab), 'Propietario');
  t.limpiar();
});

test('un alta nueva sigue directa; cambiarle el rol a alguien o nombrar un Propietario por proponer_persona, no', async () => {
  const alta = (nombre, telefono, rol) => ({ herramienta: 'proponer_persona', args: { nombre, telefono, rol } });
  const t = mundo({ 'agregá': [alta('Nueva', '5491144444444', 'Colaborador')], 'nombrá': [alta('Socia', '5491155555555', 'Propietario'), { herramienta: 'decidir', args: { id: 'P-2', si: true } }],
    'bajalo': [alta('Colab', COLAB, 'Tercero')], 'sí, nombrala': [{ herramienta: 'decidir', args: { id: 'P-2', si: true } }] });
  assert.match((await t.dice('agregá a Nueva'))[0], /quedó dado de alta/);
  const r = await t.dice('nombrá a Socia');
  assert.match(r[0], /todavía no se aplicó[\s\S]*autoridad para aprobar/);
  assert.match(r[1], /todavía no tiene respuesta/);
  assert.match((await t.dice('bajalo de rol'))[0], /pasa de "Colaborador" a "Tercero"/);
  assert.equal(t.rolDe(t.colab), 'Colaborador');
  assert.match((await t.dice('sí, nombrala'))[0], /P-2 confirmada/);
  assert.ok(t.db.prepare("SELECT 1 FROM personas WHERE telefono = '5491155555555' AND alta_manual = 1").get());
  t.limpiar();
});

test('por la API de WhatsApp no sale ningún mensaje ni archivo; un estado espera el sí', async () => {
  const llamadas = [];
  const wa = (metodo, ruta, cuerpo = {}, confirmado = false) => ({ herramienta: 'whatsapp', args: { metodo, ruta, cuerpo, confirmado } });
  const archivo = { session: 'default', chatId: `${COLAB}@c.us`, file: { data: 'eA==', filename: 'x.csv' } };
  const envios = ['/api/sendFile', '/api/SENDFILE', '/api/%73endFile', '/api/./sendFile', '/api//sendFile', '/api/sendImage', '/api/sendVoice', '/api/sendText', '/api/reply', '/api/forwardMessage', '/api/send/link-custom-preview'];
  const historia = (c) => wa('POST', '/api/{session}/status/image', { file: { data: 'eA==' } }, c);
  const t = mundo({ mandalo: [...envios.map((r) => wa('POST', r, archivo)), wa('GET', `/api/sendText?phone=${COLAB}&text=x`)], 'publicá esta': [historia(), historia(true)], 'sí, publicala': [historia(true)], grupos: [wa('GET', '/api/{session}/groups')] },
    { waha: { api: async (m, r) => { llamadas.push(`${m} ${r}`); return { status: 200, datos: [] }; } } });
  for (const [i, x] of (await t.dice('mandalo')).entries()) assert.match(x, /no se mandan mensajes|tiene que empezar/, envios[i]);
  assert.deepEqual(llamadas, []);
  const r = await t.dice('publicá esta historia');
  assert.match(r[0], /Todavía no se aplicó/);
  assert.match(r[1], /todavía no vio la ficha/);
  assert.deepEqual(llamadas, []);
  await t.dice('sí, publicala');
  await t.dice('qué grupos hay');
  assert.deepEqual(llamadas, ['POST /api/{session}/status/image', 'GET /api/{session}/groups']);
  t.limpiar();
});
