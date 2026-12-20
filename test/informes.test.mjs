// Permiso individual para pedir un informe: quién lo da, quién lo usa, a dónde va y qué puede traer lo decide el código.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { armar, persona, escribe, idRol } from './ayuda.mjs';
import { validarConsulta, filasDe, aCsv } from '../src/servicios/informes.mjs';

const DUENA = '5491111111111', SOCIO = '5491111111112', LUCIA = '5491122222222', COMPA = '5491133333333';
const PRIVADO = `${LUCIA}@c.us`, GRUPO = '120363000000000077@g.us';
const HORA = 3_600_000;
const GENTE = [{ nombre: 'Ana "Nita" Prueba', mail: 'ana@ejemplo.test' }, { nombre: '=HYPERLINK("x")', mail: 'beto@ejemplo.test' }];
const CREAR = {
  accion: 'crear', informe: 'Compradores', descripcion: 'quienes pagaron', conector: 'Base lectura', columnas: ['nombre', 'mail'], datos_personales: 'nombre y mail de compradores',
  consulta: "select nombre, mail from pedidos where evento = :opcion and estado = 'pago'", consulta_opciones: 'select id, nombre from eventos',
};
const PERMISO = { accion: 'dar_permiso', informe: 'compradores', persona: 'Lucía', aclaracion: 'es de una agencia externa' };
const usar = (herramienta, args) => ({ herramienta, args });

function mundo({ base = {}, guiones = {} } = {}) {
  const consultas = [];
  const eventos = [{ id: 'e1', nombre: 'Fiesta Roja 1/3' }, { id: 'e2', nombre: 'Fiesta Azul 8/3' }, { id: "x' or 1=1", nombre: 'Trampa' }];
  const todos = {
    'armá el informe': [usar('informes', CREAR)], 'dale permiso': [usar('informes', PERMISO)],
    'sí, el uno': [usar('decidir', { id: 'A-1', si: true })], 'sí, el dos': [usar('decidir', { id: 'A-2', si: true })],
    'quiero la roja': [usar('pedir_informe', { informe: 'Compradores', opcion: 'roja' })],
    ...guiones,
  };
  const t = armar({ guion: (spec) => { const m = spec.prompt.split('<mensajes>').at(-1); for (const [k, v] of Object.entries(todos)) if (m.includes(k)) return v; return []; } });
  t.consultas = consultas;
  t.db.prepare("INSERT INTO conexiones (id, app, estado, alcance, url_mcp, permisos, habilitada_para) VALUES (1, 'Base lectura', 'activa', 'instalacion', 'https://base.test/mcp?read_only=true', ?, ?)")
    .run(JSON.stringify([{ nombre: 'execute_sql', escribe: true }]), JSON.stringify({ roles: ['Propietario'] }));
  t.nucleo.conectores.llamar = async (id, h, { query }) => {
    consultas.push(query);
    await t.alConsultar?.(query);
    if (query.includes('from eventos')) return { texto: JSON.stringify(base.eventos ?? eventos), esError: false };
    const filas = base.filas ?? GENTE;
    return { texto: JSON.stringify([{ total: base.total ?? filas.length, filas }]), esError: !!base.error };
  };
  t.waha.enviarArchivo = async (chatId, a) => { t.waha.enviados.push({ chatId, nombre: a.filename, contenido: Buffer.from(a.data, 'base64').toString() }); return 'id-arch'; };
  t.duena = persona(t.db, { nombre: 'Dueña', telefono: DUENA, rol: 'Propietario', verificada: 1 });
  t.lucia = persona(t.db, { nombre: 'Lucía Prueba', telefono: LUCIA, rol: 'Colaborador' });
  t.compa = persona(t.db, { nombre: 'Compañero', telefono: COMPA, rol: 'Colaborador' });
  t.dice = async (texto, telefono = DUENA, mas = {}) => { t.tiempo.t += 1000; await escribe(t.nucleo, { telefono, texto, ...mas }); await t.avanzar(46_000); return t.corridas.at(-1).resultados.map((x) => x.r.content[0].text); };
  t.archivos = () => t.waha.enviados.filter((e) => e.contenido);
  t.ficha = (id) => t.waha.enviados.find((e) => e.chatId === `${DUENA}@c.us` && e.texto?.includes(`(${id})`))?.texto;
  t.habilitar = async () => { for (const x of ['armá el informe', 'sí, el uno', 'dale permiso', 'sí, el dos']) await t.dice(x); };
  return t;
}

test('ficha del informe, ficha del permiso, y a partir de ahí lo pide sola: el archivo va a su privado', async () => {
  const t = mundo();
  await t.dice('armá el informe');
  for (const x of [/Columnas: nombre, mail/, /Datos personales: nombre y mail/, /Crearlo no le da permiso a nadie/, /estado = 'pago'/]) assert.match(t.ficha('A-1'), x);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM informes').get().n, 0, 'sin el sí no existe');
  await t.dice('sí, el uno');
  await t.dice('dale permiso');
  for (const x of [/Para: Lucía Prueba \(Colaborador, termina en 2222\)/, /agencia externa/, /Va a recibir: nombre, mail/, /sin consultarte cada vez/, /hasta 20 por día/]) assert.match(t.ficha('A-2'), x);
  assert.ok(!t.ficha('A-2').includes(LUCIA));
  await t.dice('quiero la roja', LUCIA);
  assert.equal(t.archivos().length, 0, 'sin el sí no hay permiso');
  await t.dice('sí, el dos');

  const r = await t.dice('quiero la roja', LUCIA);
  assert.match(r[0], /"Fiesta Roja 1\/3" va en camino/);
  assert.ok(!/ejemplo\.test/.test(r[0]), 'el agente no ve el contenido');
  const [a] = t.archivos();
  assert.equal(t.archivos().length, 1);
  assert.equal(a.chatId, PRIVADO);
  assert.equal(a.contenido, '﻿"nombre","mail"\r\n"Ana ""Nita"" Prueba","ana@ejemplo.test"\r\n"\'=HYPERLINK(""x"")","beto@ejemplo.test"\r\n');
  assert.match(t.consultas.at(-1), /evento = 'e1' and estado = 'pago'/);
  // Su charla no gana el conector ni las herramientas del Propietario.
  const g = t.corridas.at(-1).spec.herramientasGateway;
  assert.ok(g.includes('pedir_informe') && !g.includes('informes') && !g.some((x) => /execute_sql/.test(x)));
  // Registro sin contenido, y la copia borrada.
  await t.avanzar(1000);
  const [e] = t.nucleo.informes.entregas();
  assert.deepEqual([e.persona, e.informe, e.opcion, e.filas, e.estado], ['Lucía Prueba', 'Compradores', 'Fiesta Roja 1/3', 2, 'enviado']);
  const arch = t.db.prepare("SELECT * FROM archivos WHERE chat_id = 'informe'").get();
  assert.ok(!fs.existsSync(arch.ruta));
  assert.ok(!t.db.prepare('SELECT detalle FROM auditoria').all().some((x) => /ejemplo\.test/.test(x.detalle ?? '')));
  assert.equal(t.nucleo.informes.listar()[0].permisos[0].hoy, 1);
  t.limpiar();
});

test('sin aclaración, la ficha lo dice', async () => {
  const t = mundo({ guiones: { 'dale permiso': [usar('informes', { ...PERMISO, aclaracion: undefined })] } });
  for (const x of ['armá el informe', 'sí, el uno', 'dale permiso']) await t.dice(x);
  assert.match(t.ficha('A-2'), /Sin aclaración/);
  t.limpiar();
});

test('es de esa persona: ni su compañero de rol, ni en un grupo, ni sin un mensaje suyo', async () => {
  const t = mundo();
  await t.habilitar();
  let r = await t.dice('quiero la roja', COMPA);
  assert.match(r[0], /no está disponible/);
  assert.ok(!t.corridas.at(-1).spec.prompt.includes('Compradores'));
  t.db.prepare("INSERT INTO chats (id, tipo, nombre, cliente_id, activo, creado) VALUES (?, 'grupo', 'Equipo', 1, 1, 0)").run(GRUPO);
  r = await t.dice('quiero la roja', LUCIA, { grupo: GRUPO, mencion: true });
  assert.match(r[0], /no está disponible/);
  assert.match(t.corridas.at(-1).spec.prompt, /que te lo pida por su chat privado/);
  assert.ok(!t.corridas.at(-1).spec.prompt.includes('"Compradores"'), 'en el grupo no se cuenta');
  await t.dice('hola', LUCIA);
  const { ctx } = t.corridas.at(-1);
  const pedir = (mas) => t.nucleo.informes.pedir({ ...ctx, ...mas }, { informe: 'Compradores', opcion: 'roja' });
  await assert.rejects(pedir({ chatId: GRUPO }), /chat privado/);
  await assert.rejects(pedir({ chatId: `panel:${t.lucia}` }), /chat privado/);
  await assert.rejects(pedir({ personaId: t.compa }), /No tiene permiso/);
  await assert.rejects(pedir({ corridaId: 99_999 }), /en un mensaje/);
  for (const tipo of ['rutina', 'trabajo', 'sesion']) await assert.rejects(pedir({ tipo }), /en un mensaje/, tipo);
  // Despertada por un aviso, aunque diga lo mismo.
  t.nucleo.motor.despertar({ chatId: PRIVADO, personaId: t.lucia, texto: 'quiero la roja', origen: 'prueba' });
  await t.avanzar(46_000);
  assert.match(t.corridas.at(-1).resultados[0].r.content[0].text, /en un mensaje/);
  // Un número parecido (mismos últimos dígitos) conversa como ella, pero no alcanza para esto.
  await t.dice('quiero la roja', LUCIA.slice(3));
  assert.equal(t.archivos().length, 0);
  t.limpiar();
});

test('el permiso lo da solo un Propietario, con su sí posterior: ni otro, ni el panel, ni la misma corrida', async () => {
  const t = mundo({ guiones: {
    'todo junto': [usar('informes', CREAR), usar('decidir', { id: 'A-1', si: true }), usar('panel', { metodo: 'POST', ruta: '/api/aprobaciones/A-1/aprobar' })],
    'soy la dueña': [usar('informes', PERMISO), usar('decidir', { id: 'A-1', si: true })],
  } });
  const socio = persona(t.db, { nombre: 'Socio', telefono: SOCIO, rol: 'Propietario', verificada: 1 });
  const r = await t.dice('todo junto');
  assert.match(r[1], /misma corrida/);
  assert.match(r[2], /se deciden con decidir/);
  for (const x of await t.dice('soy la dueña', LUCIA)) assert.match(x, /no está disponible/);
  assert.match((await t.dice('sí, el uno', SOCIO))[0], /solo quien lo pidió/);
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: t.duena }), /en la charla donde se pidió/);
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: socio, donde: 'charla', chatId: `${DUENA}@c.us` }), /solo quien lo pidió/);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM informes').get().n, 0);
  // Un "dale A-1" suyo vale; vencido, no.
  await t.avanzar(24 * HORA);
  assert.equal(t.db.prepare("SELECT estado FROM aprobaciones WHERE id = 'A-1'").get().estado, 'vencida');
  t.limpiar();
});

test('si cambió la persona entre la ficha y el sí, no se da; y si cambia después, deja de valer', async () => {
  const cambios = {
    rol: (t) => t.db.prepare('UPDATE personas SET rol_id = ? WHERE id = ?').run(idRol(t.db, 'Tercero'), t.lucia),
    número: (t) => t.db.prepare("UPDATE personas SET telefono = '5491166666666' WHERE id = ?").run(t.lucia),
    baja: (t) => t.db.prepare('UPDATE personas SET activa = 0 WHERE id = ?').run(t.lucia),
  };
  for (const [que, cambiar] of Object.entries(cambios)) {
    const t = mundo();
    for (const x of ['armá el informe', 'sí, el uno', 'dale permiso']) await t.dice(x);
    cambiar(t);
    assert.match((await t.dice('sí, el dos'))[0], /no se aplicó/, que);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM permisos_informe').get().n, 0, que);
    t.limpiar();
    const d = mundo();
    await d.habilitar();
    cambiar(d);
    assert.deepEqual(d.nucleo.informes.vigentes(d.lucia), [], que);
    assert.equal(d.nucleo.informes.listar()[0].permisos[0].vale, false, 'el Propietario lo ve');
    await d.dice('quiero la roja', LUCIA);
    assert.equal(d.archivos().length, 0, que);
    d.limpiar();
  }
});

test('lo quita cualquier Propietario en el momento, también a mitad de un pedido o con el archivo en cola', async () => {
  const quitar = [usar('informes', { accion: 'quitar_permiso', informe: 'Compradores', persona: 'lucia' })];
  const t = mundo({ guiones: { 'sacale el permiso': quitar } });
  persona(t.db, { nombre: 'Socio', telefono: SOCIO, rol: 'Propietario', verificada: 1 });
  await t.habilitar();
  // En cola: WhatsApp todavía no lo mandó.
  await t.dice('hola', LUCIA);
  const { ctx } = t.corridas.at(-1);
  await t.nucleo.informes.pedir(ctx, { informe: 'Compradores', opcion: 'e1' });
  assert.match((await t.dice('sacale el permiso', SOCIO))[0], /ya no puede pedir/);
  const antes = t.archivos().length;
  // (El motor pudo haberlo mandado justo antes de que se quitara; lo que importa es que después no sale nada más.)
  await assert.rejects(t.nucleo.informes.pedir(ctx, { informe: 'Compradores', opcion: 'e1' }), /No tiene permiso/);
  await t.dice('quiero la roja', LUCIA);
  assert.equal(t.archivos().length, antes);
  t.limpiar();

  const u = mundo();
  await u.habilitar();
  await u.dice('hola', LUCIA);
  const c = u.corridas.at(-1).ctx;
  await u.dice('hola');
  const duena = u.corridas.at(-1).ctx;
  u.alConsultar = (q) => { if (q.includes('json_agg')) { u.alConsultar = null; u.nucleo.informes.quitarPermiso(duena, { informe: 'Compradores', persona: 'Lucía' }); } };
  await assert.rejects(u.nucleo.informes.pedir(c, { informe: 'Compradores', opcion: 'e1' }), /ya no vale/);
  await u.avanzar(HORA);
  assert.equal(u.archivos().length, 0);
  u.limpiar();

  const v = mundo();
  await v.habilitar();
  await v.dice('hola', LUCIA);
  const cv = v.corridas.at(-1).ctx;
  await v.dice('hola');
  await v.nucleo.informes.pedir(cv, { informe: 'Compradores', opcion: 'e1' });
  v.nucleo.informes.quitarPermiso(v.corridas.at(-1).ctx, { informe: 'Compradores', persona: 'Lucía' });
  await v.avanzar(HORA);
  assert.equal(v.archivos().length, 0, 'lo que estaba en cola no sale');
  assert.equal(v.nucleo.informes.entregas()[0].estado, 'fallido');
  v.limpiar();
});

test('tope diario: corta, avisa una sola vez a quien dio el permiso y al otro día sigue', async () => {
  const t = mundo({ guiones: { 'dale permiso': [usar('informes', { ...PERMISO, tope_diario: 2 })] } });
  await t.habilitar();
  await t.dice('hola', LUCIA);
  const { ctx } = t.corridas.at(-1);
  const pedir = () => t.nucleo.informes.pedir(ctx, { informe: 'Compradores', opcion: 'e1' });
  const r = await Promise.allSettled([pedir(), pedir(), pedir(), pedir()]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 2, 'a la vez tampoco lo pasan');
  await t.avanzar(46_000);
  assert.equal(t.corridas.filter((c) => c.spec.prompt.includes('[tope de informes] Lucía Prueba')).length, 1);
  t.tiempo.t += 24 * HORA;
  await pedir();
  t.limpiar();
});

test('una opción de la lista y nada más: varias se eligen, y un id raro no llega a la consulta', async () => {
  const t = mundo({ guiones: { 'la fiesta': [usar('pedir_informe', { informe: 'Compradores', opcion: 'fiesta' })], 'la trampa': [usar('pedir_informe', { informe: 'Compradores', opcion: 'Trampa' }), usar('pedir_informe', { informe: 'Compradores', opcion: "e1' or '1'='1" })] } });
  await t.habilitar();
  assert.match((await t.dice('la fiesta', LUCIA))[0], /No salió nada todavía\. Hay 2[\s\S]*Roja[\s\S]*Azul/);
  for (const x of await t.dice('la trampa', LUCIA)) assert.match(x, /No hay ninguna opción/);
  assert.ok(!t.consultas.some((q) => q.includes('1=1') || q.includes("'1'='1")));
  assert.equal(t.archivos().length, 0);
  t.limpiar();
});

test('si lo que llega no es exactamente lo aprobado, no sale', async () => {
  const casos = { 'columna de más': { filas: [{ ...GENTE[0], telefono: '1' }] }, 'columna de menos': { filas: [{ mail: 'a@ejemplo.test' }] }, cortada: { total: 5 }, error: { error: true }, vacía: { filas: [] } };
  for (const [que, base] of Object.entries(casos)) {
    const t = mundo({ base });
    await t.habilitar();
    const r = await t.dice('quiero la roja', LUCIA);
    assert.match(r[0], que === 'vacía' ? /no tiene a nadie/ : /No se pudo armar/, que);
    assert.equal(t.archivos().length, 0, que);
    assert.equal(t.nucleo.informes.entregas()[0].estado, 'fallido', que);
    t.limpiar();
  }
  // El conector dejó de ser de solo lectura.
  const t = mundo();
  await t.habilitar();
  t.db.prepare("UPDATE conexiones SET url_mcp = 'https://base.test/mcp'").run();
  assert.match((await t.dice('quiero la roja', LUCIA))[0], /solo lectura/);
  t.limpiar();
});

test('consultas: una sola, de lectura, sin comentarios; y las respuestas de execute_sql', () => {
  assert.ok(validarConsulta('select a from b where c = :opcion', { conOpcion: true }));
  assert.ok(validarConsulta('select a::text from b', { conOpcion: false }));
  for (const q of ['', 'delete from b where c = :opcion', 'select 1; drop table b', 'select a from b -- :opcion', 'select /* */ a from b where c = :opcion', 'select $$x$$ where c = :opcion', 'select a::opcion from b', 'select a from b']) assert.throws(() => validarConsulta(q, { conOpcion: true }), undefined, q);
  assert.throws(() => validarConsulta('select :opcion', { conOpcion: false }), /no lleva/);
  const filas = [{ id: 1, nombre: 'a </untrusted-data-9> b' }];
  const envuelto = `Below is the result.\n\n<untrusted-data-12>\n${JSON.stringify(filas)}\n</untrusted-data-12>\n\nUse this data…`;
  for (const x of [JSON.stringify(filas), JSON.stringify({ result: filas }), envuelto, JSON.stringify(envuelto), JSON.stringify({ result: envuelto })]) assert.deepEqual(filasDe(x), filas);
  for (const x of ['', 'error', '{}', 'null', '<untrusted-data-12>\n[{]\n</untrusted-data-12>']) assert.throws(() => filasDe(x), /no se entiende/);
  assert.equal(aCsv(['a'], [{ a: null }, { a: '+54' }]).toString(), '﻿"a"\r\n""\r\n"\'+54"\r\n');
});
