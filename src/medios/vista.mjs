// Cómo ve el agente el adjunto de un mensaje, en cualquier lugar donde le aparezca: los mensajes nuevos, el contexto
// previo, lo que entró mientras procesaba y el historial (ampliar_contexto, buscar_mensajes).
// - Quien puede leer archivos recibe el archivo copiado en su carpeta de adjuntos, con la ruta.
// - El texto extraído (transcripción, OCR) va como dato externo.
// - Si el archivo no está, se dice por qué (se está bajando, no se pudo bajar y el motivo, se borró por antigüedad).
import path from 'node:path';
import { tipoAdjunto } from '../wa/webhook.mjs';

export function crearVistaAdjuntos({ db }) {
  const qAdjunto = db.prepare('SELECT id, tipo, ruta, estado, texto, procesado, error FROM adjuntos WHERE mensaje_seq = ? ORDER BY id LIMIT 1');
  const datoExterno = (tipo, texto, max) => `\n  <dato_externo tipo="${tipo}">\n${texto.slice(0, max)}${texto.length > max ? '\n(…recortado)' : ''}\n  </dato_externo>`;

  /** Nombre del archivo en la carpeta de la corrida: <seq>-<nombre original>. */
  const nombreEnCarpeta = (seq, ruta) => `${seq}-${path.basename(ruta).replace(/^\d+-/, '')}`;

  /**
   * Texto para agregar a la línea del mensaje m (necesita m.seq y m.tiene_adjunto; m.media_tipo si hay).
   * copiar(origen, nombre): lo llama si corresponde darle el archivo; devuelve la ruta donde queda, o tira un error.
   */
  function describir(m, { copiar = null, maxTexto = 12_000 } = {}) {
    if (!m?.tiene_adjunto || m.borrado) return '';
    const a = qAdjunto.get(m.seq);
    const tipo = a?.tipo ?? (m.media_tipo ? tipoAdjunto(m.media_tipo) : 'archivo');
    if (!a) return `\n  (adjunto: ${tipo}, no se pudo descargar)`;
    if (a.estado === 'vencido') {
      return `\n  (adjunto: ${a.tipo}, el archivo ya se borró por antigüedad${a.texto ? '; queda su texto' : ''})${a.texto ? datoExterno(a.tipo, a.texto, maxTexto) : ''}`;
    }
    if (a.estado === 'fallido') return `\n  (adjunto: ${a.tipo}, no se pudo descargar${a.error ? `: ${a.error}` : ''})`;
    if (!a.ruta) return `\n  (adjunto: ${a.tipo}, se está descargando: en un momento lo ves con ampliar_contexto)`;
    let t = `\n  (adjunto: ${a.tipo}`;
    if (copiar) {
      try {
        t += `, en ${copiar(a.ruta, nombreEnCarpeta(m.seq, a.ruta))}`;
      } catch (e) {
        t += `, no lo pude copiar a tu carpeta: ${e.message}`;
      }
    }
    if (a.procesado === 0) t += '; su texto (transcripción, texto en pantalla) todavía se está preparando';
    t += ')';
    if (a.texto) t += datoExterno(a.tipo, a.texto, maxTexto);
    return t;
  }

  return { describir, nombreEnCarpeta };
}
