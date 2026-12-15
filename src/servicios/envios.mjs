// Mandarle a otra persona un archivo de esta charla. Cada chat está aislado y sigue así: sale una copia fija que guarda
// el gateway, y el otro chat no gana acceso a nada de este.
//
// Lo que decide el código (nunca el modelo): que lo pida y lo confirme la misma persona, Propietaria, en un mensaje
// posterior a la ficha; que el destino sea una persona registrada (nunca un número escrito); que nada haya cambiado
// entre la ficha y el "sí"; el vencimiento y el registro. La ficha la escribe y la manda el gateway.
import crypto from 'node:crypto';
import { auditar } from '../db/index.mjs';
import { json } from '../util.mjs';
import { ErrorAprobacion } from './aprobaciones.mjs';

export const ACCION_ENVIO = 'enviar_archivo';
export const VIGENCIA_ENVIO = 24 * 3_600_000;
// Ningún chat se llama así: la copia no se puede pedir como F-n desde ninguna conversación, tampoco desde la de destino.
const CHAT_COPIA = 'envio';

const huella = (datos) => crypto.createHash('sha256').update(datos).digest('hex');
const plano = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const pesa = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function crearEnvios({ db, archivos, salida, aprobaciones, politica, ajustes, bitacora = null, despertar = () => {}, reloj = () => Date.now() }) {
  const registrada = `SELECT p.id, p.nombre, p.telefono, p.rol_id, r.nombre AS rol FROM personas p JOIN roles r ON r.id = p.rol_id
    WHERE p.activa = 1 AND p.alta_manual = 1 AND p.telefono IS NOT NULL`;
  const enUnaLinea = (p) => `${p.nombre ?? 'Sin nombre'} (${p.rol}, termina en ${String(p.telefono).slice(-4)})`;

  /** Tiene autoridad hoy: Propietario activo, con el número verificado o desde el panel. */
  function conAutoridad(personaId, chatId) {
    const p = db.prepare('SELECT verificada FROM personas WHERE id = ? AND activa = 1').get(personaId ?? -1);
    return !!p && (!!p.verificada || chatId === `panel:${personaId}`)
      && politica.para({ personaId }).decidir('aprobar').decision === 'permitir';
  }

  /** Escribió algo en lo que esta corrida está atendiendo (no un aviso del sistema). Con `desde`, después de ese momento. */
  const escribioEnLaCorrida = (corridaId, personaId, desde = 0) => !!db.prepare(`SELECT 1 FROM mensajes WHERE corrida_id = ? AND persona_id = ?
    AND from_me = 0 AND tipo != 'evento' AND session != 'interno' AND recibido > ? LIMIT 1`).get(corridaId ?? -1, personaId ?? -1, desde);

  /** La persona de destino, por nombre o por su id interno. Un número o un chat escritos no valen, aunque sean de alguien registrado. */
  function destino({ persona = null, personaId = null }) {
    if (personaId != null) {
      const p = db.prepare(`${registrada} AND p.id = ?`).get(Number(personaId));
      if (!p) throw new ErrorAprobacion('No hay una persona registrada y activa con ese id.');
      return p;
    }
    const busca = String(persona ?? '').trim();
    if (!busca) throw new ErrorAprobacion('Falta a quién: el nombre de una persona registrada.');
    if (busca.includes('@') || busca.replace(/\D/g, '').length >= 5) throw new ErrorAprobacion('El destino va por nombre, no por número ni por id de chat: tiene que ser una persona ya registrada.');
    const partes = plano(busca).split(/\s+/);
    const hay = db.prepare(`${registrada} AND p.nombre IS NOT NULL ORDER BY p.id`).all()
      .filter((p) => { const suyas = plano(p.nombre).split(/\s+/); return partes.every((x) => suyas.some((s) => s.startsWith(x))); });
    if (!hay.length) throw new ErrorAprobacion(`No hay una persona registrada y activa que se llame "${busca}". A un grupo o a alguien sin alta no se puede.`);
    if (hay.length > 1) throw new ErrorAprobacion(`Hay más de una: ${hay.map((p) => `${enUnaLinea(p)}, persona_id ${p.id}`).join('; ')}. Preguntá a cuál y repetí con persona_id.`);
    return hay[0];
  }

  /** Guarda la copia, deja el pedido y manda la ficha a la charla. No sale nada hasta la confirmación. */
  function pedir(ctx, { archivo, persona, personaId, datosPersonales, epigrafe = null }) {
    if (ctx.tipo !== 'orquestador' || !conAutoridad(ctx.personaId, ctx.chatId)) throw new ErrorAprobacion('Solo un Propietario, hablando con vos, manda archivos a otra persona.', 403);
    if (!escribioEnLaCorrida(ctx.corridaId, ctx.personaId)) throw new ErrorAprobacion('Esto lo tiene que pedir el Propietario en un mensaje: no sale de un aviso ni de algo automático.', 403);
    const p = destino({ persona, personaId });
    if (p.id === ctx.personaId) throw new ErrorAprobacion('Es la misma persona que lo pide: usá enviar_archivo.');
    const a = archivo();
    const declarado = String(datosPersonales ?? '').trim().slice(0, 300) || 'sin revisar';
    const archivoId = archivos.guardar({ chatId: CHAT_COPIA, nombre: a.nombre, datos: a.datos, origen: `envio:${ctx.corridaId}` });
    const copia = archivos.obtener(archivoId);
    const sha256 = huella(a.datos);
    const id = aprobaciones.pedir({
      tipo: ACCION_ENVIO, accion: ACCION_ENVIO, pedidaPor: ctx.personaId, chatOrigen: ctx.chatId, corridaId: ctx.corridaId, avisar: false,
      detalle: `mandar el archivo "${copia.nombre}" (${pesa(copia.tamano)}) a ${enUnaLinea(p)}. Datos personales: ${declarado}`,
      datos: { archivoId, nombre: copia.nombre, tamano: copia.tamano, sha256, personaId: p.id, telefono: p.telefono, rolId: p.rol_id, declarado, epigrafe },
    });
    const fecha = new Date(a.fecha).toLocaleString('es', { timeZone: ajustes.get('zona_horaria', 'UTC') || 'UTC', dateStyle: 'short', timeStyle: 'short' });
    const ficha = [
      `*Envío a otra persona (${id})*`, `Archivo: ${copia.nombre}`, `Fecha del archivo: ${fecha}`, `Tamaño: ${pesa(copia.tamano)}`,
      `Para: ${enUnaLinea(p)}`, `Datos personales: ${declarado}`, ...(epigrafe ? [`Con el texto: ${epigrafe}`] : []),
      '', '¿Lo mando? Sale solo si me decís que sí. Vence en 24 horas.',
    ].join('\n');
    const fichaId = salida.encolar({ chatId: ctx.chatId, texto: ficha, corridaId: ctx.corridaId, origen: `envio:${id}` }).at(-1);
    guardarDatos(id, { fichaId });
    auditar(db, 'envio.pedir', { actor: String(ctx.personaId), rol: ctx.rol?.nombre, decision: 'con_aprobacion', detalle: { id, archivo: copia.nombre, tamano: copia.tamano, sha256, para: p.id, declarado } });
    return { id, persona: p, nombre: copia.nombre };
  }

  function guardarDatos(id, mas) {
    const actual = json(db.prepare('SELECT datos FROM aprobaciones WHERE id = ?').get(id)?.datos, {});
    db.prepare('UPDATE aprobaciones SET datos = ? WHERE id = ?').run(JSON.stringify({ ...actual, ...mas }), id);
  }

  /** Cierra un pedido que ya no puede salir: se borra la copia y queda el motivo. */
  function cerrar(a, estado, motivo) {
    if (!db.prepare("UPDATE aprobaciones SET estado = ?, comentario = ?, decidida = ? WHERE id = ? AND estado = 'pendiente'").run(estado, motivo, reloj(), a.id).changes) return;
    archivos.borrar(a.datos.archivoId);
    auditar(db, `envio.${estado}`, { actor: 'gateway', detalle: { id: a.id, motivo } });
    bitacora?.anotar({ personaId: a.pedida_por, pedidaPor: a.pedida_por, chatId: a.chat_origen, donde: 'charla', resultado: 'rechazado', que: `${a.detalle} — no salió: ${motivo}`, ref: a.id });
  }

  // --- Reglas del pedido, se decida por donde se decida ("dale A-n", la charla, el panel o un link).
  const reglas = {
    reservada: true, // es de quien lo pidió: no se les cuenta a los demás Propietarios
    antesDeAprobar(a, { personaId, donde, chatId, corridaId }) {
      const d = a.datos;
      if (d.salidaId) throw new ErrorAprobacion(`${a.id} ya se mandó.`, 409);
      if (personaId !== a.pedida_por) throw new ErrorAprobacion(`${a.id} lo confirma solo quien lo pidió.`, 403);
      if (!['charla', 'whatsapp'].includes(donde) || chatId !== a.chat_origen) throw new ErrorAprobacion(`${a.id} se confirma con un mensaje en la charla donde se pidió.`, 403);
      const ficha = db.prepare('SELECT estado, enviado FROM salida WHERE id = ?').get(d.fichaId ?? -1);
      if (ficha?.estado !== 'enviado') throw new ErrorAprobacion(`La ficha de ${a.id} todavía no le llegó: esperá y que confirme después de verla.`, 409);
      if (donde === 'charla' && !escribioEnLaCorrida(corridaId, personaId, ficha.enviado)) throw new ErrorAprobacion(`Para ${a.id} hace falta un mensaje de quien lo pidió, posterior a la ficha.`, 409);
      if (reloj() - a.creada >= VIGENCIA_ENVIO) { cerrar(a, 'vencida', 'pasaron 24 horas sin confirmación'); throw new ErrorAprobacion(`${a.id} venció: pasaron 24 horas. Si todavía hace falta, pedilo de nuevo.`, 410); }
      let cambio = null;
      if (!conAutoridad(personaId, chatId)) cambio = 'quien lo pidió ya no tiene autoridad';
      const p = db.prepare(`${registrada} AND p.id = ?`).get(d.personaId);
      if (!cambio && !p) cambio = 'la persona de destino ya no está registrada o activa';
      else if (!cambio && (p.telefono !== d.telefono || p.rol_id !== d.rolId)) cambio = 'cambió el rol o el número de la persona de destino';
      if (!cambio) {
        let datos = null;
        try { datos = archivos.leer(archivos.obtener(d.archivoId)); } catch {}
        if (!datos || huella(datos) !== d.sha256) cambio = 'la copia del archivo ya no está como se confirmó';
      }
      if (cambio) { cerrar(a, 'rechazada', cambio); throw new ErrorAprobacion(`${a.id} no salió: ${cambio}. Si todavía hace falta, pedilo de nuevo.`, 409); }
    },
    alRechazar(a) { archivos.borrar(a.datos.archivoId); },
  };

  /** Sale la copia confirmada, tal cual (como documento, sin comprimir). Devuelve el texto para la charla. */
  function ejecutar(d, a) {
    const chatId = `${d.telefono}@c.us`;
    const nuevo = !db.prepare("SELECT 1 FROM mensajes WHERE chat_id = ? AND from_me = 0 AND tipo != 'evento' LIMIT 1").get(chatId);
    db.prepare("INSERT INTO chats (id, tipo, cliente_id, activo, creado) VALUES (?, 'directo', 1, 1, ?) ON CONFLICT(id) DO NOTHING").run(chatId, reloj());
    const [salidaId] = salida.encolar({ chatId, tipo: 'archivo', archivo: { archivoId: d.archivoId, epigrafe: d.epigrafe ?? null }, contactoNuevo: nuevo, corridaId: a.corrida_id, origen: `envio:${a.id}` });
    guardarDatos(a.id, { salidaId });
    auditar(db, 'envio.confirmar', { actor: String(a.pedida_por), decision: 'permitir', detalle: { id: a.id, archivo: d.nombre, tamano: d.tamano, sha256: d.sha256, para: d.personaId, declarado: d.declarado, salida: salidaId } });
    salida.procesar().catch(() => {});
    return `"${d.nombre}" está en camino (S-${salidaId}). Si WhatsApp no lo entrega, te aviso.`;
  }

  /** En cada vuelta del motor: vence lo que nadie confirmó y anota si lo confirmado salió o falló. */
  function revisar() {
    const ahora = reloj();
    const filas = (sql, ...x) => db.prepare(`SELECT * FROM aprobaciones WHERE accion = '${ACCION_ENVIO}' AND ${sql}`).all(...x).map((a) => ({ ...a, datos: json(a.datos, {}) }));
    for (const a of filas("estado = 'pendiente' AND creada <= ?", ahora - VIGENCIA_ENVIO)) cerrar(a, 'vencida', 'pasaron 24 horas sin confirmación');
    for (const a of filas("estado = 'aprobada' AND json_extract(datos, '$.entrega') IS NULL")) {
      const s = db.prepare('SELECT estado, error, enviado FROM salida WHERE id = ?').get(a.datos.salidaId ?? -1);
      if (!s || s.estado === 'pendiente') continue;
      guardarDatos(a.id, { entrega: s.estado });
      auditar(db, `envio.${s.estado}`, { actor: 'gateway', detalle: { id: a.id, salida: a.datos.salidaId, enviado: s.enviado, error: s.error } });
      if (s.estado !== 'fallido') continue;
      const yaAvisado = /error 463/i.test(s.error ?? ''); // la salida ya despertó a quien lo pidió
      bitacora?.anotar({ personaId: a.pedida_por, pedidaPor: a.pedida_por, chatId: a.chat_origen, donde: 'charla', resultado: 'rechazado', que: `${a.detalle} — no se pudo entregar: ${s.error ?? 'sin detalle'}`, ref: a.id });
      if (!yaAvisado) despertar({ chatId: a.chat_origen, personaId: a.pedida_por, origen: `envio:${a.id}`, texto: `[${a.id} no se entregó] ${a.detalle}. Motivo: ${s.error ?? 'desconocido'}. Contáselo a quien lo pidió.` });
    }
  }

  return { pedir, reglas, ejecutar, revisar, destino };
}
