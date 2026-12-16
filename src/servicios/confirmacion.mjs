// El sí de un Propietario a una ficha que mandó el gateway: quién lo pidió, en su charla, en un mensaje posterior a la
// ficha y antes de que venza. Lo usan los envíos a otra persona y los permisos de informes.
import { ErrorAprobacion } from './aprobaciones.mjs';

export const VIGENCIA = 24 * 3_600_000;

export function crearConfirmacion({ db, politica, reloj = () => Date.now() }) {
  /** Tiene autoridad hoy: Propietario activo, con el número verificado o desde el panel. */
  function conAutoridad(personaId, chatId) {
    const p = db.prepare('SELECT verificada FROM personas WHERE id = ? AND activa = 1').get(personaId ?? -1);
    return !!p && (!!p.verificada || chatId === `panel:${personaId}`)
      && politica.para({ personaId }).decidir('aprobar').decision === 'permitir';
  }

  /** Escribió algo en lo que esta corrida está atendiendo (no un aviso del sistema). Con `desde`, después de ese momento. */
  const escribioEnLaCorrida = (corridaId, personaId, desde = 0) => !!db.prepare(`SELECT 1 FROM mensajes WHERE corrida_id = ? AND persona_id = ?
    AND from_me = 0 AND tipo != 'evento' AND session != 'interno' AND recibido > ? LIMIT 1`).get(corridaId ?? -1, personaId ?? -1, desde);

  /** Tira si este "sí" no vale para el pedido. `alVencer`: qué hacer si ya pasó el plazo. */
  function exigir(a, { personaId, donde, chatId, corridaId }, alVencer) {
    if (personaId !== a.pedida_por) throw new ErrorAprobacion(`${a.id} lo confirma solo quien lo pidió.`, 403);
    if (!['charla', 'whatsapp'].includes(donde) || chatId !== a.chat_origen) throw new ErrorAprobacion(`${a.id} se confirma con un mensaje en la charla donde se pidió.`, 403);
    const ficha = db.prepare('SELECT estado, enviado FROM salida WHERE id = ?').get(a.datos.fichaId ?? -1);
    if (ficha?.estado !== 'enviado') throw new ErrorAprobacion(`La ficha de ${a.id} todavía no le llegó: esperá y que confirme después de verla.`, 409);
    if (donde === 'charla' && !escribioEnLaCorrida(corridaId, personaId, ficha.enviado)) throw new ErrorAprobacion(`Para ${a.id} hace falta un mensaje de quien lo pidió, posterior a la ficha.`, 409);
    if (reloj() - a.creada >= VIGENCIA) { alVencer(); throw new ErrorAprobacion(`${a.id} venció: pasaron 24 horas. Si todavía hace falta, pedilo de nuevo.`, 410); }
  }

  return { conAutoridad, escribioEnLaCorrida, exigir };
}
