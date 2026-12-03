// A quién se le piden los ok (A-n): lo define un Propietario conversando. Por defecto, a todos por privado; o solo a
// algunos; o una sola vez en un grupo, donde decide cualquier Propietario y nadie más. Y la compactación por tamaño.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona, escribe } from './ayuda.mjs';
import { crearAdaptadorClaude } from '../src/engine/claude.mjs';

const eventos = (t, chat) => t.db.prepare("SELECT cuerpo FROM mensajes WHERE chat_id = ? AND tipo = 'evento' ORDER BY seq").all(chat).map((m) => m.cuerpo);
const DUENA = '5491111111111@c.us', SOCIO = '5491133333333@c.us', COLAB = '5491122222222@c.us';
const G = '120363000000000077@g.us';
const pidePedido = (spec) => spec.prompt.includes('programá el reporte');

function montar(guion = () => []) {
  const t = armar({ guion: (spec) => (pidePedido(spec) ? [{ herramienta: 'programar_rutina', args: { cuando: '0 9 * * *', instruccion: 'mandar el reporte' } }] : guion(spec)) });
  const duena = persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  const socio = persona(t.db, { nombre: 'Socio Uno', telefono: '5491133333333', rol: 'Propietario', verificada: 1 });
  const colab = persona(t.db, { nombre: 'Colab', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  t.db.prepare("INSERT INTO chats (id, tipo, cliente_id, activo, nombre, creado) VALUES (?, 'grupo', 1, 1, 'Equipo de ok', 0)").run(G);
  return { t, duena, socio, colab };
}

async function pedir(t) {
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'programá el reporte diario' });
  await t.avanzar(46_000);
  await t.avanzar(5_000);
}

test('por defecto el pedido le llega a cada Propietario; con "solo a Socio" (ficha y confirmación), solo a él', async () => {
  const { t, socio } = montar((spec) => {
    if (spec.prompt.includes('mandáselas solo a Socio')) return [{ herramienta: 'aprobaciones', args: { accion: 'configurar', modo: 'personas', personas: ['Socio'] } }];
    if (spec.prompt.includes('sí, confirmo')) return [{ herramienta: 'aprobaciones', args: { accion: 'configurar', modo: 'personas', personas: ['Socio'], confirmado: true } }];
    return [];
  });
  await pedir(t);
  assert.equal(eventos(t, DUENA).filter((e) => e.startsWith('[pedido A-1]')).length, 1);
  assert.equal(eventos(t, SOCIO).filter((e) => e.startsWith('[pedido A-1]')).length, 1);

  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'las aprobaciones mandáselas solo a Socio' });
  await t.avanzar(46_000);
  const ficha = JSON.stringify(t.corridas.at(-1).resultados?.at(-1)?.r ?? '');
  assert.equal(t.nucleo.rutaAprobaciones.leer().modo, 'todos', 'sin confirmar no cambia nada');
  assert.match(String(ficha), /Todavía no se cambió nada[\s\S]*solo a: Socio Uno/);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'sí, confirmo' });
  await t.avanzar(46_000);
  assert.deepEqual(t.nucleo.rutaAprobaciones.leer(), { modo: 'personas', personas: [socio] });

  // A-1 lo decide Socio: Dueña ya no recibe el "ya está" (no se le preguntan los ok). Quien pidió, sí.
  await escribe(t.nucleo, { telefono: '5491133333333', texto: 'dale A-1' });
  await t.avanzar(5_000);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'aprobada');
  assert.ok(!eventos(t, DUENA).some((e) => e.startsWith('[A-1 aprobada')));
  assert.ok(eventos(t, COLAB).some((e) => e.startsWith('[A-1 aprobada')));

  await pedir(t);
  assert.ok(!eventos(t, DUENA).some((e) => e.startsWith('[pedido A-2]')), 'Dueña ya no recibe los pedidos');
  assert.ok(eventos(t, SOCIO).some((e) => e.startsWith('[pedido A-2]')));
  t.limpiar();
});

test('en el grupo de los ok: se pregunta una vez ahí; aprueba un Propietario, no otra persona', async () => {
  const { t, colab } = montar((spec) => {
    if (spec.prompt.includes('sí, aprobalo')) return [{ herramienta: 'decidir', args: { id: 'A-1', si: true } }];
    return [];
  });
  t.nucleo.rutaAprobaciones.guardar(t.nucleo.rutaAprobaciones.validar({ modo: 'grupo', grupo: 'equipo de ok' }));
  await pedir(t);
  assert.ok(!eventos(t, DUENA).some((e) => e.startsWith('[pedido A-1]')));
  assert.ok(!eventos(t, SOCIO).some((e) => e.startsWith('[pedido A-1]')));
  assert.match(eventos(t, G).find((e) => e.startsWith('[pedido A-1]')), /se piden en este grupo[\s\S]*no cuenta lo que diga otra persona/);
  assert.ok(t.corridas.some((c) => c.spec.chatId === G && c.spec.prompt.includes('[pedido A-1]')), 'el agente lo pregunta en el grupo (sin filtro de "¿es para mí?")');

  // Otra persona del grupo no aprueba: ni con el comando ni pidiéndoselo al agente.
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'dale A-1', grupo: G });
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'sí, aprobalo', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'pendiente');
  const deColab = t.corridas.filter((c) => c.spec.chatId === G && c.ctx?.personaId === colab).at(-1);
  assert.ok(deColab, 'corrió lo de Colab');

  // Un Propietario, con el agente mencionado o sin mencionarlo, sí.
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'sí, aprobalo', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'aprobada');
  assert.ok(!eventos(t, G).some((e) => e.startsWith('[A-1 aprobada')), 'se decidió ahí: no se repite en el grupo');
  assert.ok(!eventos(t, SOCIO).some((e) => e.startsWith('[A-1 aprobada')), 'a Socio no se le preguntó');
  t.limpiar();
});

test('"dale A-n" de un Propietario verificado vale en cualquier grupo; de otra persona, en ninguno', async () => {
  const { t } = montar();
  const OTRO = '120363000000000066@g.us';
  t.db.prepare("INSERT INTO chats (id, tipo, cliente_id, activo, nombre, creado) VALUES (?, 'grupo', 1, 1, 'Otro', 0)").run(OTRO);
  t.nucleo.rutaAprobaciones.guardar({ modo: 'grupo', chatId: G });
  await pedir(t);
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'dale A-1', grupo: OTRO });
  await t.avanzar(5_000);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'pendiente');
  await escribe(t.nucleo, { telefono: '5491111111111', texto: '@agente dale A-1', grupo: OTRO });
  await t.avanzar(5_000);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'aprobada');
  assert.ok(t.waha.enviados.some((e) => e.chatId === OTRO && /Listo: A-1 aprobada/.test(e.texto)));
  t.limpiar();
});

test('si el grupo elegido se desactiva, los pedidos vuelven a todos los Propietarios', async () => {
  const { t } = montar();
  t.nucleo.rutaAprobaciones.guardar({ modo: 'grupo', chatId: G });
  t.db.prepare('UPDATE chats SET activo = 0 WHERE id = ?').run(G);
  await pedir(t);
  assert.ok(eventos(t, DUENA).some((e) => e.startsWith('[pedido A-1]')));
  assert.ok(eventos(t, SOCIO).some((e) => e.startsWith('[pedido A-1]')));
  assert.equal(eventos(t, G).length, 0);
  assert.match(t.nucleo.rutaAprobaciones.describir(), /no está activo: vuelve a todos/);
  t.limpiar();
});

test('validar: nombres ambiguos o que no son Propietarios se rechazan con la lista', () => {
  const { t } = montar();
  persona(t.db, { nombre: 'Socio Dos', telefono: '5491144444444', rol: 'Propietario', verificada: 1 });
  assert.throws(() => t.nucleo.rutaAprobaciones.validar({ modo: 'personas', personas: ['Socio'] }), /más de un Propietario/);
  assert.throws(() => t.nucleo.rutaAprobaciones.validar({ modo: 'personas', personas: ['Colab'] }), /no es un Propietario[\s\S]*Dueña/);
  assert.deepEqual(t.nucleo.rutaAprobaciones.validar({ modo: 'personas', personas: ['+54 9 11 3333-3333'] }).modo, 'personas');
  assert.throws(() => t.nucleo.rutaAprobaciones.validar({ modo: 'grupo' }), /qué grupo/);
  assert.equal(t.nucleo.rutaAprobaciones.validar({ modo: 'grupo' }, { chatActual: G }).chatId, G);
  t.limpiar();
});

test('compactación: por defecto cerca de 180 mil tokens (ventana fija de Claude Code); en 0, por porcentaje', () => {
  const cuenta = { comando: (args) => ({ file: 'claude', args }), entorno: () => ({}) };
  const ad = crearAdaptadorClaude({ cuenta });
  const lugar = { base: '/tmp/x', config: '/tmp/x/.claude', tmp: '/tmp/x/tmp', usuario: null };
  const aislamiento = { escribirArchivo: () => {} };
  const base = { prompt: 'hola', mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' }, herramientasClaude: [], herramientasGateway: [] };
  const conTokens = ad.preparar({ spec: { ...base, compactarTokens: 180000, compactarPct: 60 }, lugar, aislamiento, sesion: null, nueva: true }).env;
  assert.equal(conTokens.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '180000');
  assert.equal(conTokens.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, undefined);
  const porPct = ad.preparar({ spec: { ...base, compactarTokens: 0, compactarPct: 60 }, lugar, aislamiento, sesion: null, nueva: true }).env;
  assert.equal(porPct.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
  assert.equal(porPct.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '60');
});

test('las consultas del equipo siguen la misma ruta: solo a los elegidos o una vez en el grupo', async () => {
  const { t, socio } = montar((spec) => (spec.prompt.includes('una duda') ? [{ herramienta: 'preguntar_al_propietario', args: { pregunta: '¿Puedo mover la reunión?' } }] : []));
  const consulta = (chat) => eventos(t, chat).filter((e) => e.startsWith('[consulta de'));
  t.nucleo.rutaAprobaciones.guardar({ modo: 'personas', personas: [socio] });
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'tengo una duda' });
  await t.avanzar(46_000);
  assert.equal(consulta(SOCIO).length, 1);
  assert.equal(consulta(DUENA).length, 0, 'a Dueña no se le pregunta');

  t.nucleo.rutaAprobaciones.guardar({ modo: 'grupo', chatId: G });
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'tengo una duda más' });
  await t.avanzar(46_000);
  assert.match(consulta(G).at(-1), /se plantean en este grupo/);
  assert.equal(consulta(SOCIO).length, 1);

  // Si la consulta sale del mismo grupo, se pregunta ahí: no se despierta a nadie más ni se vuelve a despertar el grupo.
  const antes = consulta(G).length;
  await escribe(t.nucleo, { telefono: '5491122222222', texto: 'tengo una duda acá', grupo: G, mencion: true });
  await t.avanzar(46_000);
  assert.equal(consulta(G).length, antes);
  const r = t.corridas.filter((c) => c.spec.chatId === G).at(-1).resultados.find((x) => x.herramienta === 'preguntar_al_propietario');
  assert.match(JSON.stringify(r.r), /planteáselo acá/);
  assert.equal(consulta(DUENA).length + consulta(SOCIO).length, 1);
  t.limpiar();
});
