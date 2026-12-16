// Cliente de WAHA (motor GOWS): sesión, QR, código de vinculación y desvincular.
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const mb = (b) => `${Math.round(Number(b) / 1024 / 1024)} MB`;
export class ErrorWaha extends Error {
  constructor(mensaje, status = 502) { super(mensaje); this.status = status; }
}

export function crearWaha({ url, apiKey, session, hookUrl, hmacKey, fetch: f = globalThis.fetch }) {
  async function llamar(ruta, { method = 'GET', body, accept = 'application/json', timeoutMs = 20_000 } = {}) {
    let r;
    try {
      r = await f(`${url}${ruta}`, {
        method,
        headers: { 'X-Api-Key': apiKey ?? '', Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new ErrorWaha(`WAHA no responde (${e.cause?.code ?? e.name}).`, 503);
    }
    return r;
  }

  // Eventos que escucha el gateway (GOWS los soporta todos): mensajes, reacciones, ediciones, borrados y votos.
  const EVENTOS = ['message.any', 'session.status', 'message.reaction', 'message.edited', 'message.revoked', 'poll.vote'];
  const configSesion = () => ({
    webhooks: [{
      url: hookUrl,
      events: EVENTOS,
      hmac: { key: hmacKey },
      retries: { policy: 'linear', delaySeconds: 5, attempts: 15 },
    }],
  });

  let eventosAlDia = false;
  const enviar = async (ruta, cuerpo, que) => idEnviado(await llamar(ruta, { method: 'POST', body: { session, ...cuerpo } }), que);
  const enc = (x) => encodeURIComponent(x);

  return {
    session,

    async estado() {
      const r = await llamar(`/api/sessions/${session}`);
      if (r.status === 404) return { status: 'NO_CREADA', me: null };
      if (r.status === 401) throw new ErrorWaha('WAHA rechazó la clave de API.', 502);
      if (!r.ok) throw new ErrorWaha(`WAHA respondió ${r.status}.`);
      const s = await r.json();
      return { status: s.status ?? 'DESCONOCIDO', me: s.me ? { id: s.me.id, nombre: s.me.pushName ?? null } : null };
    },

    /** Crea la sesión si no existe (con el webhook firmado) y la arranca si está parada. */
    async asegurar() {
      const { status } = await this.estado();
      if (status === 'NO_CREADA') {
        const r = await llamar('/api/sessions', { method: 'POST', body: { name: session, start: true, config: configSesion() } });
        if (!r.ok && r.status !== 409 && r.status !== 422) throw new ErrorWaha(`No se pudo crear la sesión (${r.status}).`);
        return;
      }
      // Sesiones creadas antes de sumar eventos: se actualiza el webhook una vez (WAHA reinicia la sesión, sin desvincular).
      if (status === 'WORKING' && !eventosAlDia) {
        const s = await llamar(`/api/sessions/${session}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const actuales = new Set(s?.config?.webhooks?.find((w) => w.url === hookUrl)?.events ?? []);
        if (s && EVENTOS.some((e) => !actuales.has(e))) {
          const r = await llamar(`/api/sessions/${session}`, { method: 'PUT', body: { config: { ...(s.config ?? {}), ...configSesion() } } });
          if (r.ok) eventosAlDia = true;
        } else if (s) eventosAlDia = true;
        return;
      }
      if (status === 'STOPPED' || status === 'FAILED') {
        // Al arrancar se reaplica la config, por si cambió la URL del webhook o la clave HMAC.
        await llamar(`/api/sessions/${session}`, { method: 'PUT', body: { config: configSesion() } });
        const r = await llamar(`/api/sessions/${session}/start`, { method: 'POST' });
        if (!r.ok && r.status !== 409 && r.status !== 422) throw new ErrorWaha(`No se pudo arrancar la sesión (${r.status}).`);
      }
    },

    /** Grupos en los que está el número: [{ id, nombre }]. */
    async grupos() {
      const r = await llamar(`/api/${session}/groups?limit=500`);
      if (!r.ok) throw new ErrorWaha(`WAHA respondió ${r.status} al listar grupos.`);
      const d = await r.json();
      const lista = Array.isArray(d) ? d : Object.values(d ?? {});
      return lista.map((g) => ({
        id: String(g.JID ?? g.id?._serialized ?? g.id ?? ''),
        nombre: g.Name ?? g.name ?? g.subject ?? null,
      })).filter((g) => g.id.endsWith('@g.us'));
    },

    /** Llamada directa a la API de WAHA (para el Propietario). `{session}` en la ruta se reemplaza. */
    async api(metodo, ruta, cuerpo = null) {
      const r = await llamar(ruta.replaceAll('{session}', session), { method: metodo, body: cuerpo ?? undefined });
      const tipo = r.headers.get('content-type') ?? '';
      const datos = tipo.includes('json') ? await r.json().catch(() => null) : tipo.startsWith('text/') ? await r.text() : `(${tipo || 'binario'}, ${r.headers.get('content-length') ?? '?'} bytes)`;
      // Con la clave del webhook se podría simular un mensaje del Propietario: las claves del gateway no salen de acá.
      let t = JSON.stringify(datos) ?? 'null';
      for (const clave of [apiKey, hmacKey]) if (clave) t = t.replaceAll(clave, '(oculta)');
      return { status: r.status, datos: JSON.parse(t) };
    },

    /** PNG del QR. Solo existe mientras el estado es SCAN_QR_CODE. */
    async qr() {
      const r = await llamar(`/api/${session}/auth/qr?format=image`, { accept: 'image/png' });
      if (!r.ok) throw new ErrorWaha('No hay QR disponible ahora.', r.status === 404 || r.status === 422 ? 409 : 502);
      return { tipo: r.headers.get('content-type') ?? 'image/png', datos: Buffer.from(await r.arrayBuffer()) };
    },

    /** Código de vinculación de 8 caracteres para cuando no se puede escanear. */
    async pedirCodigo(telefono) {
      const r = await llamar(`/api/${session}/auth/request-code`, { method: 'POST', body: { phoneNumber: telefono } });
      if (!r.ok) {
        const txt = await r.text().catch(() => '');
        throw new ErrorWaha(`WAHA no pudo generar el código (${r.status})${txt ? `: ${txt.slice(0, 200)}` : ''}.`, r.status === 422 ? 409 : 502);
      }
      const d = await r.json();
      return { codigo: d.code ?? d.pairingCode ?? null };
    },

    /** Desvincula el número y deja la sesión lista para un QR nuevo. */
    async desvincular() {
      await llamar(`/api/sessions/${session}/logout`, { method: 'POST' });
      const { status } = await this.estado();
      if (status === 'STOPPED' || status === 'FAILED') await llamar(`/api/sessions/${session}/start`, { method: 'POST' });
    },

    /** Borra la sesión de WAHA (desvincula y la elimina). Solo para números que no son el principal. */
    async borrar() {
      await llamar(`/api/sessions/${session}/logout`, { method: 'POST' }).catch(() => {});
      await llamar(`/api/sessions/${session}`, { method: 'DELETE' });
    },

    async reiniciar() {
      const r = await llamar(`/api/sessions/${session}/restart`, { method: 'POST' });
      if (!r.ok) throw new ErrorWaha(`No se pudo reiniciar la sesión (${r.status}).`);
    },

    // --- Salida.
    async enviarTexto(chatId, texto, { responderA = null, menciones = null } = {}) {
      const r = await llamar('/api/sendText', { method: 'POST', body: { session, chatId, text: texto, ...(responderA ? { reply_to: responderA } : {}), ...(menciones?.length ? { mentions: menciones } : {}) } });
      return idEnviado(r, 'texto');
    },

    /** Foto común de WhatsApp (se ve en el chat, no como documento). archivo: { mimetype, filename, data } */
    enviarImagen(chatId, archivo, { epigrafe = null, responderA = null } = {}) {
      return enviar('/api/sendImage', { chatId, file: archivo, ...(epigrafe ? { caption: epigrafe } : {}), ...(responderA ? { reply_to: responderA } : {}) }, 'foto');
    },
    enviarVideo(chatId, archivo, { epigrafe = null, responderA = null } = {}) {
      return enviar('/api/sendVideo', { chatId, file: archivo, convert: true, asNote: false, ...(epigrafe ? { caption: epigrafe } : {}), ...(responderA ? { reply_to: responderA } : {}) }, 'video');
    },
    /** Sticker: tiene que ser WebP. */
    enviarSticker(chatId, archivo) {
      return enviar('/api/sendSticker', { chatId, file: archivo }, 'sticker');
    },
    /** Reacción a un mensaje (emoji vacío la quita). */
    async reaccionar(mensajeId, emoji) {
      const r = await llamar('/api/reaction', { method: 'PUT', body: { session, messageId: mensajeId, reaction: emoji } });
      if (!r.ok) throw new ErrorWaha(`WAHA no pudo reaccionar (${r.status}).`);
      return null;
    },
    enviarUbicacion(chatId, { latitud, longitud, titulo = null }) {
      return enviar('/api/sendLocation', { chatId, latitude: latitud, longitude: longitud, ...(titulo ? { title: titulo } : {}) }, 'ubicación');
    },
    enviarContacto(chatId, { nombre, telefono, empresa = null }) {
      const digitos = String(telefono).replace(/\D/g, '');
      return enviar('/api/sendContactVcard', { chatId, contacts: [{ fullName: nombre, phoneNumber: `+${digitos}`, whatsappId: digitos, ...(empresa ? { organization: empresa } : {}) }] }, 'contacto');
    },
    enviarEncuesta(chatId, { pregunta, opciones, varias = false }) {
      return enviar('/api/sendPoll', { chatId, poll: { name: pregunta, options: opciones, multipleAnswers: !!varias } }, 'encuesta');
    },
    async editarMensaje(chatId, mensajeId, texto) {
      const r = await llamar(`/api/${session}/chats/${enc(chatId)}/messages/${enc(mensajeId)}`, { method: 'PUT', body: { text: texto } });
      if (!r.ok) throw new ErrorWaha(`WAHA no pudo editar el mensaje (${r.status}).`);
      return mensajeId;
    },
    async borrarMensaje(chatId, mensajeId) {
      const r = await llamar(`/api/${session}/chats/${enc(chatId)}/messages/${enc(mensajeId)}`, { method: 'DELETE' });
      if (!r.ok) throw new ErrorWaha(`WAHA no pudo borrar el mensaje (${r.status}).`);
      return mensajeId;
    },

    /** archivo: { mimetype, filename, data (base64) } */
    async enviarArchivo(chatId, archivo, { epigrafe = null } = {}) {
      const r = await llamar('/api/sendFile', { method: 'POST', body: { session, chatId, file: archivo, ...(epigrafe ? { caption: epigrafe } : {}) } });
      return idEnviado(r, 'archivo');
    },

    async enviarVoz(chatId, archivo) {
      const r = await llamar('/api/sendVoice', { method: 'POST', body: { session, chatId, file: archivo, convert: true } });
      return idEnviado(r, 'audio');
    },

    /** "Escribiendo…" (best effort: si falla no importa). */
    async escribiendo(chatId, prendido = true) {
      try { await llamar(prendido ? '/api/startTyping' : '/api/stopTyping', { method: 'POST', body: { session, chatId } }); } catch {}
    },

    /** Agenda (o actualiza) un contacto en la libreta del teléfono vinculado. Best effort. */
    async agendar(chatId, { nombre }) {
      const [first, ...resto] = String(nombre ?? '').trim().split(/\s+/);
      if (!first) return false;
      try {
        const r = await llamar(`/api/${session}/contacts/${encodeURIComponent(chatId)}`, { method: 'PUT', body: { firstName: first, lastName: resto.join(' ') } });
        return r.ok;
      } catch { return false; }
    },

    async visto(chatId) {
      try { await llamar('/api/sendSeen', { method: 'POST', body: { session, chatId } }); } catch {}
    },

    // --- Entrada.
    /** Teléfono (solo dígitos) de un LID, o null. */
    async telefonoDeLid(lid) {
      const r = await llamar(`/api/${session}/lids/${encodeURIComponent(lid)}`);
      if (!r.ok) return null;
      const d = await r.json().catch(() => null);
      const pn = String(d?.pn ?? '').replace(/@.*$/, '').replace(/\D/g, '');
      return pn || null;
    },

    /** LID (con @lid) de un teléfono, o null. */
    async lidDeTelefono(telefono) {
      const r = await llamar(`/api/${session}/lids/pn/${encodeURIComponent(telefono)}`);
      if (!r.ok) return null;
      const d = await r.json().catch(() => null);
      return d?.lid ?? null;
    },

    /**
     * Baja un adjunto de WAHA directo a un archivo, por partes (un video de cientos de MB no pasa por la memoria).
     * La URL que manda WAHA puede tener otro host (WAHA_BASE_URL): se usa solo la ruta. Se escribe en
     * "<destino>.parcial" y se renombra al terminar: nunca queda un archivo a medias con el nombre final.
     */
    async descargarA(urlMedia, destino, { maxBytes = 2048 * 1024 * 1024, timeoutMs = 15 * 60_000, libreMinimo = 0 } = {}) {
      let ruta;
      try { const u = new URL(urlMedia); ruta = u.pathname + u.search; } catch { ruta = String(urlMedia); }
      if (!ruta.startsWith('/api/files/')) throw new ErrorWaha('URL de adjunto inesperada.', 400);
      let r;
      try {
        r = await f(`${url}${ruta}`, { headers: { 'X-Api-Key': apiKey ?? '', Accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        throw new ErrorWaha(`WAHA no responde (${e.cause?.code ?? e.name}).`, 503);
      }
      if (!r.ok) throw new ErrorWaha(`WAHA no entregó el adjunto (${r.status}${r.status === 404 ? ': ya no lo tiene' : ''}).`, r.status === 404 ? 404 : 502);
      const largo = Number(r.headers.get('content-length') ?? 0);
      const cortar = () => { try { r.body?.cancel?.().catch?.(() => {}); } catch {} };
      if (largo > maxBytes) { cortar(); throw new ErrorWaha(`pesa ${mb(largo)} y el tope es ${mb(maxBytes)}`, 413); }
      if (largo && libreMinimo) {
        let libre = Infinity;
        try { const st = fs.statfsSync(path.dirname(destino)); libre = Number(st.bavail) * Number(st.bsize); } catch {}
        if (libre - largo < libreMinimo) { cortar(); throw new ErrorWaha(`no hay lugar en el disco (pesa ${mb(largo)}, quedan ${mb(libre)})`, 507); }
      }
      const parcial = `${destino}.parcial`;
      let tamano = 0;
      const tope = new Transform({
        transform(parte, _c, listo) {
          tamano += parte.length;
          if (tamano > maxBytes) listo(new ErrorWaha(`pesa más de ${mb(maxBytes)}, el tope`, 413));
          else listo(null, parte);
        },
      });
      try {
        const origen = r.body ? Readable.fromWeb(r.body) : Readable.from([]);
        await pipeline(origen, tope, fs.createWriteStream(parcial, { mode: 0o600 }));
        fs.renameSync(parcial, destino);
      } catch (e) {
        fs.rmSync(parcial, { force: true });
        if (e instanceof ErrorWaha) throw e;
        throw new ErrorWaha(`se cortó la descarga (${e.cause?.code ?? e.code ?? e.name})`, 503);
      }
      return { tamano, tipo: r.headers.get('content-type') ?? 'application/octet-stream' };
    },

    /**
     * El adjunto de un mensaje, pedido de nuevo a WAHA (cuando el evento llegó sin archivo o el archivo ya venció:
     * WAHA borra los suyos a los 3 minutos). Devuelve { url, mimetype, filename, error } o null.
     */
    async mediaDeMensaje(chatId, mensajeId, sesion = session) {
      const r = await llamar(`/api/${enc(sesion)}/chats/${enc(chatId)}/messages/${enc(mensajeId)}?downloadMedia=true`, { timeoutMs: 5 * 60_000 });
      if (!r.ok) throw new ErrorWaha(`WAHA no encontró el mensaje (${r.status}).`, r.status === 404 ? 404 : 502);
      const d = await r.json().catch(() => null);
      return d?.media ?? null;
    },
  };

  async function idEnviado(r, que) {
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new ErrorWaha(`WAHA no pudo enviar el ${que} (${r.status})${txt ? `: ${txt.slice(0, 200)}` : ''}.`, r.status >= 500 ? 503 : 502);
    }
    const d = await r.json().catch(() => ({}));
    return typeof d?.id === 'string' ? d.id : d?.id?._serialized ?? d?.key?.id ?? null;
  }
}

/** WhatsApp acepta el número internacional solo con dígitos (sin +, espacios ni guiones). */
export function normalizarTelefono(t) {
  const d = String(t ?? '').replace(/\D/g, '');
  if (d.length < 8 || d.length > 15) return null;
  return d;
}
