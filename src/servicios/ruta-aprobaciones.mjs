// A quién le llegan los pedidos de aprobación (A-n) y las consultas del equipo. Lo define un Propietario conversando,
// con ficha y confirmación.
// - todos (por defecto): el agente se lo cuenta a cada Propietario en su privado.
// - personas: solo a los Propietarios elegidos, en su privado.
// - grupo: una sola vez, en un grupo; ahí decide cualquier Propietario que conteste desde su número.
// Cualquier Propietario puede decidir siempre desde su privado o el panel: esto define a quién se le pregunta.
import { json } from '../util.mjs';

const CLAVE = 'aprobaciones_ruta';
const MODOS = ['todos', 'personas', 'grupo'];

export function leerRuta(ajustes) {
  const r = json(ajustes?.get(CLAVE) ?? '', null);
  return r && MODOS.includes(r.modo) ? r : { modo: 'todos' };
}

/** El grupo donde se piden los ok (o null). Ahí vale el "dale A-n" de un Propietario. */
export function grupoDeAprobaciones(ajustes) {
  const r = leerRuta(ajustes);
  return r.modo === 'grupo' && r.chatId ? r.chatId : null;
}

const digitos = (t) => String(t ?? '').replace(/\D/g, '');
const normal = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

export function crearRutaAprobaciones({ db, ajustes }) {
  const propietarios = () => db.prepare(`SELECT p.id, p.nombre, p.telefono FROM personas p JOIN roles r ON r.id = p.rol_id
    WHERE r.nombre = 'Propietario' AND r.predefinido = 1 AND p.activa = 1 AND p.verificada = 1 AND p.telefono IS NOT NULL ORDER BY p.id`).all();
  const grupo = (id) => db.prepare("SELECT id, nombre, activo FROM chats WHERE id = ? AND tipo = 'grupo'").get(String(id ?? ''));
  const privado = (p) => ({ chatId: `${p.telefono}@c.us`, personaId: p.id });

  /** Dónde se le pregunta al Propietario. Si lo configurado ya no sirve (se fue la persona, se desactivó el grupo), a todos. */
  function destinos() {
    const r = leerRuta(ajustes);
    const todos = propietarios();
    if (r.modo === 'personas') {
      const elegidos = todos.filter((p) => (r.personas ?? []).includes(p.id));
      if (elegidos.length) return { modo: 'personas', chats: elegidos.map(privado), personas: elegidos };
    }
    if (r.modo === 'grupo') {
      const g = grupo(r.chatId);
      if (g?.activo) return { modo: 'grupo', chats: [{ chatId: g.id, personaId: null }], grupo: g, personas: todos };
    }
    return { modo: 'todos', chats: todos.map(privado), personas: todos };
  }

  /** Los Propietarios que reciben los links firmados (siempre por privado: el link es personal). */
  function aQuienLinks() {
    const d = destinos();
    return d.modo === 'personas' ? d.personas : propietarios();
  }

  function buscarPersona(t) {
    const todos = propietarios();
    const tel = digitos(t);
    if (tel.length >= 6) {
      const p = todos.find((x) => digitos(x.telefono).endsWith(tel) || tel.endsWith(digitos(x.telefono)));
      if (p) return p;
    }
    const n = normal(t);
    const exactos = todos.filter((x) => normal(x.nombre) === n);
    const parecidos = exactos.length ? exactos : todos.filter((x) => n && normal(x.nombre).split(/\s+/).includes(n.split(/\s+/)[0]));
    if (parecidos.length === 1) return parecidos[0];
    const lista = todos.map((x) => x.nombre ?? `+${x.telefono}`).join(', ');
    throw new Error(parecidos.length > 1
      ? `"${t}" coincide con más de un Propietario (${parecidos.map((x) => x.nombre).join(', ')}): decí cuál.`
      : `"${t}" no es un Propietario con número verificado. Los Propietarios son: ${lista || 'ninguno'}.`);
  }

  /** Normaliza lo que pidió el Propietario. `chatActual`: si lo pide en un grupo y no dice cuál, es ese. */
  function validar({ modo, personas = [], grupo: g = null }, { chatActual = null } = {}) {
    if (!MODOS.includes(modo)) throw new Error('El modo es todos, personas o grupo.');
    if (modo === 'todos') return { modo };
    if (modo === 'personas') {
      if (!Array.isArray(personas) || !personas.length) throw new Error('Decí a qué Propietarios (nombre o teléfono).');
      return { modo, personas: [...new Set(personas.map((x) => buscarPersona(x).id))] };
    }
    let id = g ? String(g).trim() : (chatActual && String(chatActual).endsWith('@g.us') ? chatActual : null);
    if (!id) throw new Error('Decí qué grupo (o pedilo desde el grupo).');
    if (!id.endsWith('@g.us')) {
      const n = normal(id);
      const grupos = db.prepare("SELECT id, nombre FROM chats WHERE tipo = 'grupo' AND activo = 1").all().filter((c) => normal(c.nombre).includes(n));
      if (grupos.length !== 1) throw new Error(grupos.length ? `Hay más de un grupo que coincide: ${grupos.map((c) => c.nombre).join(', ')}.` : `No encontré un grupo activo llamado "${g}".`);
      id = grupos[0].id;
    }
    const c = grupo(id);
    if (!c) throw new Error('Ese grupo no está entre los chats del agente.');
    if (!c.activo) throw new Error(`El agente no está activo en "${c.nombre ?? id}": activalo primero.`);
    return { modo, chatId: c.id };
  }

  function describir(r = leerRuta(ajustes)) {
    const nombres = (ids) => propietarios().filter((p) => ids.includes(p.id)).map((p) => p.nombre ?? `+${p.telefono}`).join(', ');
    if (r.modo === 'personas') return `Los pedidos de ok y las consultas del equipo se le hacen solo a: ${nombres(r.personas ?? []) || '(nadie válido: vuelve a todos)'}, por privado.`;
    if (r.modo === 'grupo') {
      const g = grupo(r.chatId);
      return `Los pedidos de ok y las consultas del equipo se hacen una sola vez en el grupo "${g?.nombre ?? r.chatId}"${g?.activo ? '' : ' (no está activo: vuelve a todos)'}; ahí decide cualquier Propietario que conteste ("dale A-n" o un sí claro), nadie más. Todo lo que se pide queda a la vista del grupo.`;
    }
    return 'Los pedidos de ok y las consultas del equipo se le hacen a cada Propietario por privado (todos).';
  }

  const guardar = (r) => ajustes.set(CLAVE, JSON.stringify(r));

  return { leer: () => leerRuta(ajustes), destinos, aQuienLinks, validar, describir, guardar, propietarios };
}
