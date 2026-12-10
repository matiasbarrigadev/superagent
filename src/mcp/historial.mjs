// Historial del chat para el agente: ampliar el contexto hacia atrás y buscar mensajes anteriores.
// Lo que ve cada uno lo decide el gateway, no el modelo:
// - Por defecto, solo el chat en curso.
// - Otro chat solo lo pide el Propietario.
// - Un Tercero (o alguien con rol de cliente) solo ve su propio chat.
// - En un grupo con cliente asignado, se busca en los chats de ese mismo cliente.
// - En un grupo sin cliente (por ejemplo, un equipo interno), solo en ese grupo.
// La fuente es la tabla mensajes (lo que guarda la política de cada número) más lo que mandó el agente.
import { ErrorHerramienta } from './servidor.mjs';
import { esGrupo } from '../util.mjs';

const MAX_CONTEXTO = 100;
const MAX_RESULTADOS = 30;
const ESCANEO = 5000;
const MAX_COPIAS = 10;

export const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function crearHistorial({ db, ajustes, politica = null, numeros = null, reloj = () => Date.now(), adjunto = null }) {
  const zona = () => ajustes.get('zona_horaria', 'UTC') || 'UTC';
  function hora(ms) {
    try {
      return new Intl.DateTimeFormat('es', { timeZone: zona(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
    } catch { return new Date(ms).toISOString().slice(5, 16).replace('T', ' '); }
  }
  function fecha(ms) {
    try { return new Intl.DateTimeFormat('es', { timeZone: zona(), day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(ms)); } catch { return new Date(ms).toISOString().slice(0, 10); }
  }
  /** "2026-12-05" o "2026-12-05 14:30" en la zona de la instalación → ms. finDelDia: hasta el último minuto del día. */
  function aMs(v, finDelDia = false) {
    if (v == null || v === '') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(String(v).trim());
    if (!m) throw new ErrorHerramienta(`Fecha "${v}" inválida: usá AAAA-MM-DD o AAAA-MM-DD HH:MM.`);
    const [, a, me, d, h, mi] = m.map(Number);
    const conHora = m[4] != null;
    const utc = Date.UTC(a, me - 1, d, conHora ? h : finDelDia ? 23 : 0, conHora ? mi : finDelDia ? 59 : 0, finDelDia && !conHora ? 59 : 0);
    // Corrige por el desfase de la zona en ese momento.
    let desfase = 0;
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zona(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(utc)).map((x) => [x.type, x.value]));
      desfase = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utc;
    } catch { /* zona inválida: UTC */ }
    return utc - desfase + (finDelDia && !conHora ? 999 : 0);
  }

  const esPropietario = (ctx) => ctx.rol?.nombre === 'Propietario';
  const soloSuChat = (ctx) => ctx.variante === 'tercero' || ['Tercero', 'Cliente'].includes(ctx.rol?.nombre);
  const clienteDe = (chatId) => db.prepare('SELECT cliente_id FROM chats WHERE id = ?').get(chatId)?.cliente_id ?? null;

  /** Chats en los que puede buscar esta corrida (null = todos, solo el Propietario). */
  function alcance(ctx, chat) {
    const pedido = String(chat ?? '').trim();
    if (!pedido) return [ctx.chatId];
    if (esPropietario(ctx)) {
      if (/^todos$/i.test(pedido)) return null;
      return [resolverChat(pedido)];
    }
    if (soloSuChat(ctx)) throw new ErrorHerramienta('Solo podés ver el historial de esta conversación.');
    const cliente = esGrupo(ctx.chatId) ? clienteDe(ctx.chatId) : null;
    // Grupo de un cliente: los chats de ese mismo cliente. Grupo interno o charla directa: solo este chat.
    const permitidos = cliente && cliente !== 1
      ? db.prepare("SELECT id FROM chats WHERE cliente_id = ? AND id NOT LIKE 'panel:%'").all(cliente).map((r) => r.id)
      : [ctx.chatId];
    if (/^todos$/i.test(pedido)) return permitidos;
    const c = resolverChat(pedido, permitidos);
    if (!permitidos.includes(c)) throw new ErrorHerramienta(cliente && cliente !== 1 ? 'Desde acá solo podés buscar en los chats de este mismo cliente.' : 'Desde acá solo podés buscar en esta conversación: otro chat lo pide el Propietario.');
    return [c];
  }
  function resolverChat(pedido, entre = null) {
    let c = db.prepare("SELECT id FROM chats WHERE id = ? OR (nombre = ? COLLATE NOCASE AND id NOT LIKE 'panel:%') ORDER BY id = ? DESC LIMIT 1").get(pedido, pedido, pedido);
    if (!c && pedido.length >= 3) {
      const parecidos = db.prepare("SELECT id, nombre FROM chats WHERE id NOT LIKE 'panel:%' AND nombre LIKE ? COLLATE NOCASE LIMIT 5").all(`%${pedido}%`)
        .filter((x) => !entre || entre.includes(x.id));
      if (parecidos.length === 1) c = parecidos[0];
      else if (parecidos.length > 1) throw new ErrorHerramienta(`Hay varios chats con "${pedido}": ${parecidos.map((x) => `${x.nombre} (${x.id})`).join(', ')}. Usá el id.`);
    }
    if (!c) throw new ErrorHerramienta(`No encontré el chat "${pedido}".`);
    return c.id;
  }

  /** M-n → fila (de los chats permitidos). */
  function mensajeRef(ref, chats) {
    const n = /^M-(\d+)$/i.exec(String(ref ?? '').trim());
    if (!n) throw new ErrorHerramienta('Indicá el mensaje con su marca M-n.');
    const m = db.prepare('SELECT seq, chat_id, recibido FROM mensajes WHERE seq = ?').get(Number(n[1]));
    if (!m || (chats && !chats.includes(m.chat_id))) throw new ErrorHerramienta(`M-${n[1]} no es un mensaje de ${chats?.length === 1 ? 'esta conversación' : 'los chats que podés ver'}.`);
    return m;
  }

  /**
   * Mensajes de los chats (null = todos) en orden, con lo que mandó el agente y sin los ecos de WhatsApp de eso.
   * desc + limite: los últimos; filtro: función sobre el texto (para buscar).
   */
  function filas(chats, { desde = null, hasta = null, antesSeq = null, despuesSeq = null, limite = MAX_CONTEXTO, orden = 'DESC', filtro = null, corrida = null }) {
    const donde = ["m.tipo IS NOT 'evento'", "m.session != 'interno'",
      `NOT (m.from_me = 1 AND EXISTS (SELECT 1 FROM salida s WHERE s.chat_id = m.chat_id AND s.estado = 'enviado' AND (s.waha_id = m.id OR s.contenido = m.cuerpo)))`];
    const args = [];
    if (chats) { donde.push(`m.chat_id IN (${chats.map(() => '?').join(',')})`); args.push(...chats); }
    if (desde != null) { donde.push('m.recibido >= ?'); args.push(desde); }
    if (hasta != null) { donde.push('m.recibido <= ?'); args.push(hasta); }
    // Lo que esta corrida ya tiene en el prompt (los mensajes nuevos) no se repite.
    if (corrida != null) { donde.push('m.corrida_id IS NOT ?'); args.push(corrida); }
    if (antesSeq != null) { donde.push('m.seq < ?'); args.push(antesSeq); }
    if (despuesSeq != null) { donde.push('m.seq > ?'); args.push(despuesSeq); }
    const tope = filtro ? ESCANEO : limite;
    const recibidos = db.prepare(`SELECT m.*, p.nombre AS nombre_persona, c.nombre AS nombre_chat, m.recibido AS t FROM mensajes m
      LEFT JOIN personas p ON p.id = m.persona_id LEFT JOIN chats c ON c.id = m.chat_id
      WHERE ${donde.join(' AND ')} ORDER BY m.seq ${orden} LIMIT ?`).all(...args, tope);
    // Lo que mandó el agente (texto), en la misma ventana.
    const dS = ["s.estado = 'enviado'", "s.tipo = 'texto'"];
    const aS = [];
    if (chats) { dS.push(`s.chat_id IN (${chats.map(() => '?').join(',')})`); aS.push(...chats); }
    if (desde != null) { dS.push('s.enviado >= ?'); aS.push(desde); }
    if (hasta != null) { dS.push('s.enviado <= ?'); aS.push(hasta); }
    if (antesSeq != null) {
      // Hasta el primer mensaje desde antesSeq (si no hay ninguno, sin corte).
      const corte = db.prepare('SELECT recibido FROM mensajes WHERE seq >= ? ORDER BY seq LIMIT 1').get(antesSeq)?.recibido;
      if (corte != null) { dS.push('s.enviado < ?'); aS.push(corte); }
    }
    if (despuesSeq != null) { dS.push('s.enviado > ?'); aS.push(db.prepare('SELECT recibido FROM mensajes WHERE seq = ?').get(despuesSeq)?.recibido ?? 0); }
    const propios = db.prepare(`SELECT s.id, s.chat_id, s.contenido AS cuerpo, s.enviado AS t, c.nombre AS nombre_chat FROM salida s LEFT JOIN chats c ON c.id = s.chat_id
      WHERE ${dS.join(' AND ')} ORDER BY s.id ${orden} LIMIT ?`).all(...aS, tope).map((x) => ({ ...x, propio: true }));
    let todas = [...recibidos, ...propios];
    if (filtro) todas = todas.filter((x) => filtro(`${x.cuerpo ?? ''} ${x.nombre_persona ?? x.nombre_remitente ?? ''}`));
    todas.sort((a, b) => (orden === 'DESC' ? b.t - a.t : a.t - b.t));
    return todas.slice(0, limite).sort((a, b) => a.t - b.t);
  }

  function rolDe(x) {
    if (!x.persona_id || !politica) return null;
    const cliente = clienteDe(x.chat_id) ?? 1;
    return politica.rolDe(x.persona_id, cliente)?.nombre ?? null;
  }
  /**
   * Adjuntos en el historial: el tipo, su texto (recortado) o por qué no está; a quien lee archivos se le copian los
   * de los últimos MAX_COPIAS mensajes con archivo del resultado (los demás se piden con alrededor: M-n).
   */
  function conAdjuntos(ctx, filasR) {
    const conArchivo = filasR.filter((x) => x.tiene_adjunto && !x.propio && !x.from_me && !x.borrado);
    const copiar = new Set(conArchivo.slice(-MAX_COPIAS).map((x) => x.seq));
    return (x) => {
      if (!x.tiene_adjunto || x.propio || x.from_me || x.borrado) return '';
      if (!adjunto) return ' (adjunto)';
      const sinCopia = ctx?.conArchivos && !copiar.has(x.seq) ? `\n  (archivo sin copiar: para tenerlo, buscar_mensajes con alrededor: M-${x.seq})` : '';
      return adjunto(copiar.has(x.seq) ? ctx : { ...ctx, conArchivos: false }, x, 1500) + sinCopia;
    };
  }

  function linea(x, { conChat = false, adj = () => (x.tiene_adjunto ? ' (adjunto)' : '') } = {}) {
    const donde = conChat ? `${x.nombre_chat || x.chat_id} · ` : '';
    if (x.propio) return `[${donde}${hora(x.t)} · S-${x.id}] (vos): ${x.cuerpo ?? ''}`;
    const marca = x.session && x.session !== 'panel' ? ` · M-${x.seq}` : '';
    const cuando = hora((x.ts ? x.ts * 1000 : x.t));
    if (x.from_me) return `[${donde}${cuando}${marca}] (desde el número): ${x.cuerpo ?? ''}`;
    const quien = x.nombre_persona || x.nombre_remitente || (x.telefono ? `+${x.telefono}` : 'Alguien');
    const rol = rolDe(x);
    return `[${donde}${cuando}${marca}] ${quien}${rol ? ` (${rol})` : ''}: ${x.borrado ? '(borró este mensaje)' : x.cuerpo ?? ''}${x.editado ? ' (editado)' : ''}${adj(x)}`;
  }

  /** Aviso si los mensajes de esos chats se borran por antigüedad y lo pedido llega más atrás. */
  function avisoAntiguedad(chats, desde) {
    if (!numeros?.listar) return '';
    const sesiones = chats
      ? db.prepare(`SELECT DISTINCT session FROM mensajes WHERE chat_id IN (${chats.map(() => '?').join(',')})`).all(...chats).map((r) => r.session)
      : null;
    let dias = null;
    try {
      for (const f of numeros.listar()) {
        if (!f.politica?.dias || (sesiones && !sesiones.includes(f.nombre))) continue;
        dias = dias == null ? f.politica.dias : Math.min(dias, f.politica.dias);
      }
    } catch { return ''; }
    if (!dias) return '';
    const corte = reloj() - dias * 86_400_000;
    if (desde != null && desde >= corte) return '';
    return `\n(Este número guarda los mensajes ${dias} días: lo anterior al ${fecha(corte)} se borró por antigüedad y no se puede ver.)`;
  }

  function ampliar(ctx, { n = 30, antes_de = null } = {}) {
    if (!ctx.chatId) throw new ErrorHerramienta('Esta corrida no tiene una conversación.');
    const cant = Math.max(1, Math.min(MAX_CONTEXTO, Math.floor(Number(n) || 30)));
    const antesSeq = antes_de ? mensajeRef(antes_de, [ctx.chatId]).seq : null;
    const r = filas([ctx.chatId], { antesSeq, limite: cant, corrida: ctx.corridaId ?? null });
    if (!r.length) return `No hay mensajes guardados${antesSeq ? ` antes de M-${antesSeq}` : ''} en esta conversación.${avisoAntiguedad([ctx.chatId], null)}`;
    const cab = `(Historial: ${r.length} mensaje${r.length === 1 ? '' : 's'} de esta conversación${antesSeq ? ` antes de M-${antesSeq}` : ''}, del más viejo al más nuevo. Ya los viste o son anteriores: no los respondas de nuevo.)`;
    const adj = conAdjuntos(ctx, r);
    return `${cab}\n${r.map((x) => linea(x, { adj })).join('\n')}${r.length < cant ? avisoAntiguedad([ctx.chatId], null) : ''}`;
  }

  function buscar(ctx, { texto = '', desde = null, hasta = null, alrededor = null, chat = null } = {}) {
    if (!ctx.chatId) throw new ErrorHerramienta('Esta corrida no tiene una conversación.');
    const chats = alcance(ctx, chat);
    const conChat = !chats || chats.length > 1;
    if (alrededor) {
      const m = mensajeRef(alrededor, chats);
      const antes = filas([m.chat_id], { antesSeq: m.seq + 1, limite: 8 });
      const despues = filas([m.chat_id], { despuesSeq: m.seq, limite: 7, orden: 'ASC' });
      const vistos = new Set();
      const r = [...antes, ...despues].filter((x) => { const k = x.propio ? `S${x.id}` : `M${x.seq}`; if (vistos.has(k)) return false; vistos.add(k); return true; });
      const adj = conAdjuntos(ctx, r);
      return `(Alrededor de M-${m.seq}${m.chat_id !== ctx.chatId ? `, en ${db.prepare('SELECT nombre FROM chats WHERE id = ?').get(m.chat_id)?.nombre ?? m.chat_id}` : ''}: ${r.length} mensajes en orden.)\n${r.map((x) => linea(x, { adj })).join('\n')}`;
    }
    const palabras = sinAcentos(texto).split(/\s+/).filter((w) => w.length >= 2);
    const d = aMs(desde), h = aMs(hasta, true);
    if (!palabras.length && d == null && h == null) throw new ErrorHerramienta('Indicá texto a buscar, un rango de fechas (desde/hasta) o alrededor: M-n.');
    const filtro = palabras.length ? (t) => { const s = sinAcentos(t); return palabras.every((w) => s.includes(w)); } : null;
    const r = filas(chats, { desde: d, hasta: h, limite: MAX_RESULTADOS, filtro, corrida: ctx.corridaId ?? null });
    const donde = !chats ? 'todos los chats' : chats.length > 1 ? `${chats.length} chats` : 'esta conversación';
    const que = [palabras.length ? `"${String(texto).trim()}"` : null, d != null ? `desde ${hora(d)}` : null, h != null ? `hasta ${hora(h)}` : null].filter(Boolean).join(', ');
    const aviso = avisoAntiguedad(chats, d);
    if (!r.length) return `No encontré mensajes (${que}) en ${donde}.${aviso}`;
    const adj = conAdjuntos(ctx, r);
    return `(${r.length === MAX_RESULTADOS ? `Los ${MAX_RESULTADOS} más recientes` : r.length} resultado${r.length === 1 ? '' : 's'} para ${que} en ${donde}, en orden. Para ver lo que se habló alrededor de uno: buscar_mensajes con alrededor: M-n.)\n${r.map((x) => linea(x, { conChat, adj })).join('\n')}${aviso}`;
  }

  return { ampliar, buscar, aMs };
}
