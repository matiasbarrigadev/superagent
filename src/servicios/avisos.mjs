// Avisos al Propietario: quedan en el panel y, si su número está verificado, le llegan por WhatsApp.
// Por WhatsApp (seguridad de la cuenta, va en código): por defecto a un solo Propietario, el principal; el mismo
// evento no se repite dentro de unas horas; y si van a varios, cada uno con su saludo y su nombre (la salida además
// los espacia: nunca el mismo texto a varios en el mismo segundo).
import crypto from 'node:crypto';
import { variantes } from '../wa/salida.mjs';

export function crearAvisos({ db, salida, ajustes = null, reloj = () => Date.now(), log = console }) {
  /** Chats de WhatsApp de los Propietarios con número verificado. */
  function chatsPropietario() {
    return db.prepare(`SELECT p.telefono FROM personas p JOIN roles r ON r.id = p.rol_id
      WHERE r.nombre = 'Propietario' AND r.predefinido = 1 AND p.activa = 1 AND p.verificada = 1 AND p.telefono IS NOT NULL`).all()
      .map((r) => `${r.telefono}@c.us`);
  }

  /** Propietarios verificados, con el principal primero (ajuste propietario_principal o, si no, el más antiguo). */
  function propietariosVerificados() {
    const todos = db.prepare(`SELECT p.id, p.nombre, p.telefono FROM personas p JOIN roles r ON r.id = p.rol_id
      WHERE r.nombre = 'Propietario' AND r.predefinido = 1 AND p.activa = 1 AND p.verificada = 1 AND p.telefono IS NOT NULL ORDER BY p.id`).all();
    const elegido = Number(ajustes?.get('propietario_principal') ?? 0);
    const i = todos.findIndex((p) => p.id === elegido);
    if (i > 0) todos.unshift(...todos.splice(i, 1));
    return todos;
  }

  /** El mismo evento (mismo tipo y texto, sin contar números) no vuelve a salir por WhatsApp dentro de avisos_repetir_horas. */
  function yaAvisado(clave) {
    const horas = Math.max(1, ajustes?.num('avisos_repetir_horas', 6) ?? 6);
    const k = `aviso_enviado:${crypto.createHash('sha1').update(clave).digest('hex').slice(0, 16)}`;
    const previo = Number(ajustes?.get(k) ?? 0);
    if (previo && reloj() - previo < horas * 3_600_000) return true;
    ajustes?.set(k, String(reloj()));
    return false;
  }

  function alPropietario(texto, { tipo = 'aviso', chatOrigen = null, personaOrigen = null, whatsapp = true, clave = null, todos = false } = {}) {
    const id = Number(db.prepare('INSERT INTO avisos (tipo, texto, chat_origen, persona_origen, ts) VALUES (?, ?, ?, ?, ?)')
      .run(tipo, String(texto).slice(0, 4000), chatOrigen, personaOrigen, reloj()).lastInsertRowid);
    if (whatsapp && !yaAvisado(clave ?? `${tipo}:${String(texto).replace(/\d+/g, '#').trim()}`)) {
      const aTodos = todos || ajustes?.get('avisos_destino') === 'todos';
      const destino = aTodos ? propietariosVerificados() : propietariosVerificados().slice(0, 1);
      destino.forEach((p, i) => {
        // Uno solo: el texto tal cual. Varios: cada uno con su saludo y su nombre, nunca el mismo texto exacto.
        const t = destino.length > 1 ? variantes(texto, p.nombre)[i % 6] : texto;
        salida.encolar({ chatId: `${p.telefono}@c.us`, texto: t, origen: `aviso:${id}` });
      });
      salida.procesar().catch((e) => log.warn('[avisos]', e.message));
    }
    return id;
  }

  function consultasAbiertas() {
    return db.prepare(`SELECT a.id, a.texto, a.chat_origen, a.ts, p.nombre, p.telefono FROM avisos a LEFT JOIN personas p ON p.id = a.persona_origen
      WHERE a.tipo = 'consulta' AND a.estado = 'abierto' ORDER BY a.id DESC LIMIT 20`).all();
  }

  const resolverConsultasDe = (chatId) => db.prepare("UPDATE avisos SET estado = 'resuelto' WHERE tipo = 'consulta' AND chat_origen = ? AND estado = 'abierto'").run(chatId);

  function listar({ limite = 50 } = {}) {
    return db.prepare('SELECT * FROM avisos ORDER BY id DESC LIMIT ?').all(limite);
  }

  return {
    alPropietario, chatsPropietario, consultasAbiertas, resolverConsultasDe, listar,
    marcarLeidos: () => db.prepare('UPDATE avisos SET leido = 1 WHERE leido = 0').run().changes,
    resolver: (id) => db.prepare("UPDATE avisos SET estado = 'resuelto', leido = 1 WHERE id = ?").run(Number(id)).changes,
  };
}
