// Por qué un mensaje de WhatsApp no tuvo respuesta. El motivo sale de lo que quedó registrado (el descarte del gateway,
// o cómo terminó la corrida que lo leyó), nunca de una suposición. No incluye el contenido de los mensajes.

export const MOTIVOS = {
  chat_inactivo: 'el chat está apagado',
  contexto: 'grupo sin mención (lo lee como contexto)',
  filtro_grupo: 'charla del grupo que no era para el agente (lo decidió el filtro)',
  sin_conversar: 'su rol no puede conversar',
  sin_alta: 'número sin alta (no se le responde hasta darlo de alta)',
};

const MAX_LINEAS = 60;

export function crearAtencion({ db, ajustes, reloj = () => Date.now() }) {
  function hora(ms) {
    const o = { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    try { return new Intl.DateTimeFormat('es', { timeZone: ajustes.get('zona_horaria', 'UTC') || 'UTC', ...o }).format(new Date(ms)); } catch { return new Intl.DateTimeFormat('es', { timeZone: 'UTC', ...o }).format(new Date(ms)); }
  }

  function motivo(m) {
    if (m.descarte) return MOTIVOS[m.descarte] ?? m.descarte;
    if (m.procesado === 3) return 'falló después de 3 intentos';
    if (m.procesado === 0) return 'todavía en cola';
    if (m.decidio) return m.decidio.charAt(0).toLowerCase() + m.decidio.slice(1);
    return 'el agente lo leyó y terminó el turno sin enviar nada ni anotar por qué';
  }

  /** Mensajes de personas dadas de alta sin nada enviado en la corrida que los leyó (o que nunca llegaron a una). */
  function sinAtender({ desde, persona = '' }) {
    const q = `%${String(persona ?? '').trim()}%`;
    return db.prepare(`SELECT m.seq, m.chat_id, m.recibido, m.descarte, m.procesado, m.corrida_id, p.nombre, p.telefono, c.tipo AS tipo_chat, c.nombre AS chat, r.nombre AS rol,
        (SELECT titulo FROM corrida_pasos x WHERE x.corrida_id = m.corrida_id AND x.nombre LIKE '%\\_\\_no\\_responder' ESCAPE '\\' ORDER BY x.id DESC LIMIT 1) AS decidio
      FROM mensajes m JOIN personas p ON p.id = m.persona_id JOIN roles r ON r.id = p.rol_id LEFT JOIN chats c ON c.id = m.chat_id
      WHERE p.alta_manual = 1 AND m.from_me = 0 AND m.canal = 'whatsapp' AND m.tipo IS NOT 'evento' AND m.recibido >= ?
        AND (COALESCE(p.nombre, '') LIKE ? OR COALESCE(p.telefono, '') LIKE ?)
        AND (m.descarte IS NOT NULL OR m.procesado IN (0, 3)
          OR (m.procesado = 1 AND m.corrida_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM salida s WHERE s.corrida_id = m.corrida_id AND s.chat_id = m.chat_id)))
      ORDER BY m.seq DESC`).all(desde, q, q).map((m) => ({ ...m, motivo: motivo(m) }));
  }

  function informe({ persona = '', dias = 7 } = {}) {
    const d = Math.max(1, Math.min(90, Math.floor(Number(dias) || 7)));
    const filas = sinAtender({ desde: reloj() - d * 86_400_000, persona });
    const de = persona ? ` de "${persona}"` : '';
    if (!filas.length) return `No hay mensajes${de} sin atender en los últimos ${d} días.`;
    const cuenta = new Map();
    for (const f of filas) cuenta.set(f.motivo, (cuenta.get(f.motivo) ?? 0) + 1);
    const lineas = filas.slice(0, MAX_LINEAS).map((f) => `- [${hora(f.recibido)} · M-${f.seq}] ${f.nombre ?? `+${f.telefono}`} (${f.rol}), ${f.tipo_chat === 'grupo' ? `grupo ${f.chat ?? f.chat_id}` : 'chat directo'}: ${f.motivo}`);
    return `${filas.length} mensaje${filas.length === 1 ? '' : 's'}${de} sin atender en los últimos ${d} días:\n${[...cuenta].sort((a, b) => b[1] - a[1]).map(([m, n]) => `- ${n}: ${m}`).join('\n')}\n\nDetalle, del más nuevo al más viejo${filas.length > MAX_LINEAS ? ` (los últimos ${MAX_LINEAS})` : ''}:\n${lineas.join('\n')}`;
  }

  return { sinAtender, informe };
}
