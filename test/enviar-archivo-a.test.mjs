// enviar_archivo_a: un archivo de esta charla para otra persona. Rol, destino, confirmación, vencimiento y registro
// los decide el código; acá se prueba que no hay forma de saltearlos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { armar, persona, escribe, idRol } from './ayuda.mjs';

const DUENA = '5491111111111', SOCIO = '5491111111112', LUCIA = '5491122222222';
const CHAT = `${DUENA}@c.us`, DESTINO = `${LUCIA}@c.us`;
const HORA = 3_600_000;
const MANDAR = { archivo: 'lista.csv', persona: 'Lucía', datos_personales: '3 correos de clientes', epigrafe: 'Acá va' };

/** La Dueña pide "mandalo"; `pasos` son las llamadas de ese turno. Con "sí, mandalo" el agente decide A-1. */
function mundo({ pasos = [{ herramienta: 'enviar_archivo_a', args: MANDAR }], guion = null } = {}) {
  const t = armar({
    guion: async (spec, ctx, llamar) => {
      if (spec.rutas?.salida) {
        fs.mkdirSync(spec.rutas.salida, { recursive: true });
        if (!fs.existsSync(path.join(spec.rutas.salida, 'lista.csv'))) fs.writeFileSync(path.join(spec.rutas.salida, 'lista.csv'), 'version confirmada');
        t.carpeta = spec.rutas.salida;
      }
      const propio = await guion?.(spec, ctx, llamar);
      if (propio) return propio;
      if (spec.prompt.includes('pedido: mandalo')) return pasos;
      if (spec.prompt.includes('sí, mandalo')) return [{ herramienta: 'decidir', args: { id: 'A-1', si: true } }];
      if (spec.prompt.includes('no, dejalo')) return [{ herramienta: 'decidir', args: { id: 'A-1', si: false } }];
      return [];
    },
  });
  t.waha.enviarArchivo = async (chatId, archivo, o) => { t.waha.enviados.push({ chatId, nombre: archivo.filename, contenido: Buffer.from(archivo.data, 'base64').toString(), epigrafe: o?.epigrafe }); return 'id-arch'; };
  t.duena = persona(t.db, { nombre: 'Dueña', telefono: DUENA, rol: 'Propietario', verificada: 1 });
  t.lucia = persona(t.db, { nombre: 'Lucía Prueba', telefono: LUCIA, rol: 'Colaborador' });
  t.dice = async (texto, telefono = DUENA, mas = {}) => { t.tiempo.t += 1000; await escribe(t.nucleo, { telefono, texto, ...mas }); await t.avanzar(46_000); };
  t.archivos = () => t.waha.enviados.filter((e) => e.contenido);
  t.pedido = (id = 'A-1') => { const a = t.db.prepare('SELECT * FROM aprobaciones WHERE id = ?').get(id); return a ? { ...a, datos: JSON.parse(a.datos) } : null; };
  t.copia = () => t.db.prepare("SELECT * FROM archivos WHERE chat_id = 'envio' ORDER BY id DESC").get();
  t.respuestas = () => t.corridas.at(-1).resultados.map((x) => x.r.content[0].text);
  return t;
}

test('ficha, sí de quien lo pidió, sale la copia confirmada y queda el registro', async () => {
  const t = mundo();
  t.nucleo.ajustes.set('zona_horaria', 'America/Argentina/Buenos_Aires');
  await t.dice('pedido: mandalo');
  assert.equal(t.archivos().length, 0, 'nada sale sin el sí');
  const ficha = t.waha.enviados.find((e) => e.chatId === CHAT && /Envío a otra persona/.test(e.texto)).texto;
  for (const x of [/lista\.csv/, /Fecha del archivo: \d/, /Para: Lucía Prueba \(Colaborador, termina en 2222\)/, /Datos personales: 3 correos de clientes/, /Con el texto: Acá va/]) assert.match(ficha, x);
  assert.ok(!ficha.includes(LUCIA), 'el número completo no');
  // El original cambia después de la ficha: sale lo que se confirmó.
  fs.writeFileSync(path.join(t.carpeta, 'lista.csv'), 'otra cosa');
  await t.dice('sí, mandalo');
  assert.deepEqual(t.archivos(), [{ chatId: DESTINO, nombre: 'lista.csv', contenido: 'version confirmada', epigrafe: 'Acá va' }]);
  await t.avanzar(1000);
  const a = t.pedido();
  assert.equal(a.estado, 'aprobada');
  assert.equal(a.datos.entrega, 'enviado');
  const reg = t.db.prepare("SELECT accion, actor, detalle FROM auditoria WHERE accion LIKE 'envio.%' ORDER BY id").all();
  assert.deepEqual(reg.map((x) => x.accion), ['envio.pedir', 'envio.confirmar', 'envio.enviado']);
  const d = JSON.parse(reg[1].detalle);
  assert.equal(reg[1].actor, String(t.duena));
  assert.equal(d.para, t.lucia);
  assert.match(d.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(reg).includes('version confirmada'), 'sin el contenido');
  assert.ok(t.nucleo.bitacora.listar().some((b) => b.ref === 'A-1' && b.resultado === 'aprobado'));
  // Ni el destino ni el origen pueden volver a pedir la copia como F-n.
  assert.equal(t.copia().chat_id, 'envio');
  t.limpiar();
});

test('sin autoridad no se puede: otros roles, un Propietario sin verificar, una rutina, un trabajo o un aviso', async () => {
  const t = mundo();
  persona(t.db, { nombre: 'Colab', telefono: '5491133333333', rol: 'Colaborador' });
  const sinVerificar = persona(t.db, { nombre: 'Nuevo', telefono: '5491144444444', rol: 'Propietario' });
  await t.dice('pedido: mandalo', '5491133333333');
  assert.match(t.respuestas()[0], /no está disponible/);
  assert.ok(!t.corridas.at(-1).spec.herramientasGateway.includes('enviar_archivo_a'));
  await t.dice('pedido: mandalo', '5491144444444');
  assert.ok(t.corridas.at(-1).resultados[0].r.isError);
  // Aunque la herramienta estuviera a mano, la regla vuelve a mirar.
  await t.dice('hola');
  const { ctx } = t.corridas.at(-1);
  const p = { archivo: () => { throw new Error('no debería leer nada'); }, persona: 'Lucía', datosPersonales: 'no tiene' };
  for (const tipo of ['rutina', 'trabajo', 'sesion']) assert.throws(() => t.nucleo.envios.pedir({ ...ctx, tipo }, p), /Solo un Propietario/, tipo);
  assert.throws(() => t.nucleo.envios.pedir({ ...ctx, personaId: sinVerificar }, p), /Solo un Propietario/);
  assert.throws(() => t.nucleo.envios.pedir({ ...ctx, corridaId: 9999 }, p), /en un mensaje/, 'un aviso del sistema no es un pedido');
  assert.equal(t.pedido(), null);
  t.limpiar();
});

test('el destino es una persona registrada: ni números, ni grupos, ni inactivas, ni sin alta, ni a adivinar', async () => {
  const t = mundo();
  const d = (o) => t.nucleo.envios.destino(o);
  for (const x of [LUCIA, `+54 9 11 2222-2222`, DESTINO, '120363000000000077@g.us', 'Lucía 5491122222222']) assert.throws(() => d({ persona: x }), /no por número/, x);
  assert.throws(() => d({ personaId: Number(LUCIA) }), /No hay una persona/, 'un teléfono como id tampoco');
  assert.throws(() => d({ persona: '' }), /Falta a quién/);
  t.db.prepare("INSERT INTO chats (id, tipo, nombre, cliente_id, activo, creado) VALUES ('120363000000000077@g.us', 'grupo', 'Ventas', 1, 1, 0)").run();
  assert.throws(() => d({ persona: 'Ventas' }), /A un grupo/);
  const ana = persona(t.db, { nombre: 'Ana Uno', telefono: '5491155555551' });
  assert.equal(d({ persona: 'ANÁ' }).id, ana, 'sin acentos ni mayúsculas');
  t.db.prepare('UPDATE personas SET activa = 0 WHERE id = ?').run(ana);
  assert.throws(() => d({ persona: 'Ana' }), /No hay una persona/);
  assert.throws(() => d({ personaId: ana }), /No hay una persona/);
  t.db.prepare('UPDATE personas SET activa = 1, alta_manual = 0 WHERE id = ?').run(ana);
  assert.throws(() => d({ persona: 'Ana' }), /No hay una persona/);
  t.db.prepare('UPDATE personas SET alta_manual = 1 WHERE id = ?').run(ana);
  const otra = persona(t.db, { nombre: 'Ana Dos', telefono: '5491155555552' });
  assert.throws(() => d({ persona: 'Ana' }), new RegExp(`Ana Uno .*persona_id ${ana}; Ana Dos .*persona_id ${otra}`));
  assert.equal(d({ persona: 'Ana Dos' }).id, otra);
  assert.equal(d({ personaId: otra }).id, otra);
  t.limpiar();
});

test('un sí de la misma corrida, de otro Propietario, del panel o anterior a la ficha no manda nada', async () => {
  const t = mundo({
    pasos: [{ herramienta: 'enviar_archivo_a', args: MANDAR }, { herramienta: 'decidir', args: { id: 'A-1', si: true } }, { herramienta: 'panel', args: { metodo: 'POST', ruta: '/api/aprobaciones/A-1/aprobar' } }],
  });
  const socio = persona(t.db, { nombre: 'Socio', telefono: SOCIO, rol: 'Propietario', verificada: 1 });
  await t.dice('pedido: mandalo');
  assert.match(t.respuestas()[1], /misma corrida/);
  assert.match(t.respuestas()[2], /se deciden con decidir/);
  await t.dice('sí, mandalo', SOCIO);
  assert.match(t.respuestas()[0], /solo quien lo pidió/);
  assert.ok(!t.corridas.at(-1).spec.prompt.includes('lista.csv'), 'al otro Propietario ni se le muestra');
  await t.dice('dale A-1', SOCIO);
  assert.ok(t.waha.enviados.some((e) => e.chatId === `${SOCIO}@c.us` && /solo quien lo pidió/.test(e.texto ?? '')));
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: socio, donde: 'charla', chatId: CHAT }), /solo quien lo pidió/);
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: t.duena }), /en la charla donde se pidió/, 'desde el panel');
  // Una corrida que no atiende un mensaje suyo posterior a la ficha (por ejemplo, la despertó un aviso).
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: t.duena, donde: 'charla', chatId: CHAT, corridaId: t.corridas[0].ctx.corridaId }), /posterior a la ficha/);
  // La ficha todavía no le llegó.
  const f = t.pedido().datos.fichaId;
  t.db.prepare("UPDATE salida SET estado = 'pendiente', no_antes_de = ? WHERE id = ?").run(t.tiempo.t + HORA, f);
  await t.dice('sí, mandalo');
  assert.match(t.respuestas()[0], /todavía no le llegó/);
  assert.equal(t.archivos().length, 0);
  assert.equal(t.pedido().estado, 'pendiente');
  t.limpiar();
});

test('"dale A-1" de quien lo pidió también vale, y dos a la vez mandan uno solo', async () => {
  const t = mundo();
  await t.dice('pedido: mandalo');
  await escribe(t.nucleo, { telefono: DUENA, texto: 'dale A-1' });
  const o = { personaId: t.duena, donde: 'whatsapp', chatId: CHAT };
  const r = await Promise.allSettled([t.nucleo.aprobaciones.aprobar('A-1', o), t.nucleo.aprobaciones.aprobar('a-1', o)]);
  assert.ok(r.filter((x) => x.status === 'fulfilled').length <= 1);
  await t.avanzar(180_000);
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', o), /ya está aprobada/);
  assert.equal(t.archivos().length, 1);
  t.limpiar();
});

test('si algo cambió entre la ficha y el sí, no sale y se borra la copia', async () => {
  const cambios = {
    'rol del destino': (t) => t.db.prepare('UPDATE personas SET rol_id = ? WHERE id = ?').run(idRol(t.db, 'Tercero'), t.lucia),
    'número del destino': (t) => t.db.prepare("UPDATE personas SET telefono = '5491166666666' WHERE id = ?").run(t.lucia),
    'destino dado de baja': (t) => t.db.prepare('UPDATE personas SET activa = 0 WHERE id = ?').run(t.lucia),
    'copia alterada': (t) => fs.writeFileSync(t.copia().ruta, 'alterada'),
  };
  for (const [que, cambiar] of Object.entries(cambios)) {
    const t = mundo();
    await t.dice('pedido: mandalo');
    cambiar(t);
    await t.dice('sí, mandalo');
    assert.match(t.respuestas()[0], /no salió/, que);
    assert.equal(t.archivos().length, 0, que);
    assert.equal(t.pedido().estado, 'rechazada', que);
    assert.ok(!fs.existsSync(t.copia().ruta), que);
    t.limpiar();
  }
  // Quien lo pidió dejó de ser Propietario.
  const t = mundo();
  await t.dice('pedido: mandalo');
  t.db.prepare('UPDATE personas SET rol_id = ? WHERE id = ?').run(idRol(t.db, 'Colaborador'), t.duena);
  await assert.rejects(t.nucleo.aprobaciones.aprobar('A-1', { personaId: t.duena, donde: 'whatsapp', chatId: CHAT }), /ya no tiene autoridad/);
  assert.equal(t.archivos().length, 0);
  t.limpiar();
});

test('vence a las 24 horas, y vencido o rechazado se borra la copia', async () => {
  const t = mundo();
  await t.dice('pedido: mandalo');
  await t.avanzar(23 * HORA);
  assert.equal(t.pedido().estado, 'pendiente');
  await t.avanzar(HORA);
  assert.equal(t.pedido().estado, 'vencida');
  assert.ok(!fs.existsSync(t.copia().ruta));
  await t.dice('sí, mandalo');
  assert.match(t.respuestas()[0], /ya está vencida/);
  assert.equal(t.archivos().length, 0);
  t.limpiar();
  const r = mundo();
  await r.dice('pedido: mandalo');
  await r.dice('no, dejalo');
  assert.equal(r.pedido().estado, 'rechazada');
  assert.ok(!fs.existsSync(r.copia().ruta));
  assert.equal(r.archivos().length, 0);
  r.limpiar();
});

test('si WhatsApp no lo entrega, queda registrado y se le avisa a quien lo pidió', async () => {
  const t = mundo();
  t.waha.enviarArchivo = async () => { throw new Error('sin conexión'); };
  await t.dice('pedido: mandalo');
  await t.dice('sí, mandalo');
  for (let i = 0; i < 8; i++) await t.avanzar(HORA / 2);
  assert.equal(t.pedido().datos.entrega, 'fallido');
  assert.ok(t.db.prepare("SELECT 1 FROM auditoria WHERE accion = 'envio.fallido'").get());
  assert.ok(t.corridas.some((c) => c.spec.prompt.includes('A-1 no se entregó')), 'el agente lo sabe');
  t.limpiar();
});

test('sin declarar datos personales la ficha dice "sin revisar"; un F-n de otro chat no se puede mandar', async () => {
  const t = mundo({ pasos: [
    { herramienta: 'enviar_archivo_a', args: { ...MANDAR, datos_personales: ' ' } },
    { herramienta: 'enviar_archivo_a', args: { ...MANDAR, archivo: 'F-77' } },
    { herramienta: 'enviar_archivo_a', args: { ...MANDAR, archivo: '../config/.credentials.json' } },
    { herramienta: 'enviar_archivo_a', args: { ...MANDAR, persona: 'Dueña' } },
  ] });
  fs.mkdirSync(path.join(t.config.dataDir, 'salientes'), { recursive: true });
  fs.writeFileSync(path.join(t.config.dataDir, 'salientes', 'x'), 'ajeno');
  t.db.prepare("INSERT INTO archivos (id, chat_id, nombre, ruta, creado) VALUES (77, '5491199999999@c.us', 'ajeno.pdf', ?, 0)").run(path.join(t.config.dataDir, 'salientes', 'x'));
  await t.dice('pedido: mandalo');
  assert.ok(t.waha.enviados.some((e) => /Datos personales: sin revisar/.test(e.texto ?? '')));
  const r = t.respuestas();
  assert.match(r[1], /No hay un archivo F-77/);
  assert.match(r[2], /directamente en/);
  assert.match(r[3], /misma persona/);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM aprobaciones').get().n, 1);
  t.limpiar();
});
