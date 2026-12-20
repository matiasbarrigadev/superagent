// Informes con permiso individual: una persona pide por su chat privado un archivo que un Propietario ya le habilitó,
// sin aprobación cada vez.
//
// Lo que decide el código (nunca el modelo): la consulta y las columnas son fijas; quien pide solo elige una opción de
// una lista; tiene que escribirlo esa persona, desde el número con el que se le dio el permiso; el archivo lo arma el
// gateway y va siempre a ese número. El permiso lo da un Propietario con ficha y un sí posterior, y lo quita cualquiera.
import { auditar } from '../db/index.mjs';
import { json } from '../util.mjs';
import { soloLectura } from '../conectores/lectura.mjs';
import { ErrorAprobacion } from './aprobaciones.mjs';
import { VIGENCIA } from './confirmacion.mjs';

export const ACCION_INFORME = 'informe_crear';
export const ACCION_PERMISO = 'informe_permiso';
export const TOPE_DIARIO = 20;
const CHAT_COPIA = 'informe'; // ningún chat se llama así: la copia no se puede pedir como F-n
const MAX_FILAS = 100_000, MAX_TEXTO = 30_000_000;

const plano = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const limpio = (t, n) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Una sola consulta de lectura, sin comentarios ni punto y coma (va adentro de otra). */
export function validarConsulta(sql, { conOpcion }) {
  const s = String(sql ?? '').trim();
  if (!/^(select|with)\b/i.test(s)) throw new ErrorAprobacion('La consulta tiene que empezar con SELECT o WITH.');
  if (/;|--|\/\*|\$\$/.test(s)) throw new ErrorAprobacion('La consulta va sola: sin punto y coma ni comentarios.');
  if (s.length > 8000) throw new ErrorAprobacion('La consulta es demasiado larga.');
  const usa = /(^|[^:\w]):opcion\b/.test(s);
  if (conOpcion && !usa) throw new ErrorAprobacion('La consulta tiene que usar :opcion (sin comillas) para filtrar por lo que se elige.');
  if (!conOpcion && usa) throw new ErrorAprobacion('La consulta de opciones no lleva :opcion.');
  return s;
}

/** Las filas de una respuesta de execute_sql: JSON pelado o envuelto como texto no confiable (Supabase). */
export function filasDe(texto) {
  let v = json(texto, null);
  if (v && !Array.isArray(v) && typeof v === 'object') v = v.rows ?? v.result ?? null;
  if (!Array.isArray(v)) {
    const t = typeof v === 'string' ? v : String(texto ?? '');
    const ini = /<(untrusted-data-[\w-]+)>\s*\n/.exec(t);
    const fin = ini ? t.lastIndexOf(`\n</${ini[1]}>`) : -1;
    v = ini && fin > ini.index ? json(t.slice(ini.index + ini[0].length, fin), null) : null;
  }
  if (!Array.isArray(v)) throw new Error('El conector contestó algo que no se entiende.');
  return v;
}

/** CSV para planillas: todo entre comillas, y nada que la planilla tome como fórmula. */
export function aCsv(columnas, filas) {
  const celda = (v) => {
    const s = v == null ? '' : String(v);
    return `"${(/^\s*[=+\-@]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
  };
  const lineas = [columnas, ...filas.map((f) => columnas.map((c) => f[c]))].map((r) => r.map(celda).join(','));
  return Buffer.from(`﻿${lineas.join('\r\n')}\r\n`);
}

export function crearInformes({ db, conectores, archivos, salida, aprobaciones, confirmacion, destino, ajustes, bitacora = null, avisarA = () => {}, despertar = () => {}, reloj = () => Date.now() }) {
  const zona = () => ajustes.get('zona_horaria', 'UTC') || 'UTC';
  const dia = (ts) => new Date(ts).toLocaleDateString('es', { timeZone: zona() });
  const obtener = (nombre) => {
    const i = db.prepare('SELECT * FROM informes WHERE activo = 1').all().find((x) => plano(x.nombre) === plano(nombre));
    if (!i) throw new ErrorAprobacion(`No hay un informe "${limpio(nombre, 60)}".`, 404);
    return { ...i, columnas: json(i.columnas, []) };
  };
  const nombreDe = (id) => db.prepare('SELECT nombre FROM personas WHERE id = ?').get(id ?? -1)?.nombre ?? 'alguien';

  async function correr(informe, sql) {
    const c = conectores.obtener(informe.conexion_id);
    if (c.estado !== 'activa' || !soloLectura(c)) throw new ErrorAprobacion(`El conector ${c.app} no está activo o dejó de ser de solo lectura.`, 409);
    const r = await conectores.llamar(c.id, 'execute_sql', { query: sql }, { max: MAX_TEXTO });
    if (r.esError) throw new Error('El conector devolvió un error.');
    return filasDe(r.texto);
  }

  async function opciones(informe) {
    const filas = await correr(informe, informe.consulta_opciones);
    return filas.filter((f) => /^[\w-]{1,64}$/.test(String(f.id ?? '')) && f.nombre != null).map((f) => ({ id: String(f.id), nombre: limpio(f.nombre, 120) }));
  }

  async function filasPara(informe, opcionId) {
    if (!/^[\w-]{1,64}$/.test(opcionId)) throw new Error('Opción no válida.');
    const consulta = informe.consulta.replace(/(^|[^:\w]):opcion\b/g, (_, antes) => `${antes}'${opcionId}'`);
    const [r] = await correr(informe, `select count(*) as total, coalesce(json_agg(x), '[]'::json) as filas from (\n${consulta}\n) x`);
    const lista = typeof r?.filas === 'string' ? json(r.filas, null) : r?.filas;
    // Ni cortado ni con columnas de más: si no es exactamente lo aprobado, no sale.
    if (!Array.isArray(lista) || Number(r.total) !== lista.length) throw new Error('La lista llegó incompleta.');
    if (lista.length > MAX_FILAS) throw new Error('La lista es demasiado grande.');
    const esperadas = [...informe.columnas].sort().join('|');
    if (lista.some((f) => Object.keys(f).sort().join('|') !== esperadas)) throw new Error('Las columnas no son las aprobadas.');
    return lista;
  }

  // --- Alta de informes y permisos: siempre con ficha y el sí posterior de quien lo pidió.
  function exigirPropietario(ctx) {
    if (ctx.tipo !== 'orquestador' || !confirmacion.conAutoridad(ctx.personaId, ctx.chatId)) throw new ErrorAprobacion('Solo un Propietario, hablando con vos, maneja informes y permisos.', 403);
    if (!confirmacion.escribioEnLaCorrida(ctx.corridaId, ctx.personaId)) throw new ErrorAprobacion('Esto lo tiene que pedir el Propietario en un mensaje.', 403);
  }

  function pedirOk(ctx, accion, detalle, datos, titulo, lineas) {
    const id = aprobaciones.pedir({ tipo: accion, accion, pedidaPor: ctx.personaId, chatOrigen: ctx.chatId, corridaId: ctx.corridaId, avisar: false, detalle, datos });
    const ficha = [`*${titulo} (${id})*`, ...lineas, '', '¿Lo confirmás? Vale solo si me decís que sí. Vence en 24 horas.'].join('\n');
    const fichaId = salida.encolar({ chatId: ctx.chatId, texto: ficha, corridaId: ctx.corridaId, origen: `informe:${id}` }).at(-1);
    db.prepare('UPDATE aprobaciones SET datos = ? WHERE id = ?').run(JSON.stringify({ ...datos, fichaId }), id);
    return id;
  }

  async function crear(ctx, { nombre, descripcion, conector, consulta, consultaOpciones, columnas, datosPersonales }) {
    exigirPropietario(ctx);
    const n = limpio(nombre, 60);
    if (n.length < 3) throw new ErrorAprobacion('El informe necesita un nombre.');
    if (db.prepare('SELECT nombre FROM informes WHERE activo = 1').all().some((x) => plano(x.nombre) === plano(n))) throw new ErrorAprobacion('Ya hay un informe con ese nombre: quitá el anterior o usá otro.', 409);
    const c = db.prepare("SELECT * FROM conexiones WHERE estado = 'activa' AND alcance <> 'persona'").all().find((x) => plano(x.app) === plano(conector));
    if (!c) throw new ErrorAprobacion('Ese conector no existe o no está activo.', 404);
    if (!soloLectura(c)) throw new ErrorAprobacion(`${c.app} puede escribir: un informe usa un conector de solo lectura.`);
    if (!json(c.permisos, []).some((h) => h.nombre === 'execute_sql')) throw new ErrorAprobacion(`${c.app} no tiene execute_sql.`);
    const cols = (Array.isArray(columnas) ? columnas : []).map((x) => String(x).trim());
    if (!cols.length || cols.length > 20 || new Set(cols).size !== cols.length || cols.some((x) => !/^[\p{L}\d_ ]{1,40}$/u.test(x))) throw new ErrorAprobacion('Faltan las columnas, con el nombre exacto que devuelve la consulta.');
    const personales = limpio(datosPersonales, 300);
    if (!personales) throw new ErrorAprobacion('Falta decir qué datos personales tiene.');
    const d = {
      nombre: n, descripcion: limpio(descripcion, 300), conexion_id: c.id, columnas: cols, datos_personales: personales,
      consulta: validarConsulta(consulta, { conOpcion: true }), consulta_opciones: validarConsulta(consultaOpciones, { conOpcion: false }),
    };
    const ops = await opciones(d);
    if (!ops.length) throw new ErrorAprobacion('La consulta de opciones no devolvió nada: tiene que traer id y nombre.');
    const id = pedirOk(ctx, ACCION_INFORME, `crear el informe "${n}"`, d, 'Informe nuevo', [
      `Nombre: ${n}`, ...(d.descripcion ? [`Qué es: ${d.descripcion}`] : []), `Columnas: ${cols.join(', ')}`, `Datos personales: ${personales}`,
      `Se elige entre ${ops.length} opciones, por ejemplo: ${ops.slice(0, 3).map((o) => o.nombre).join('; ')}`,
      `Sale de: ${c.app} (solo lectura)`, `Consulta: ${d.consulta}`, 'Crearlo no le da permiso a nadie.',
    ]);
    return { id };
  }

  function darPermiso(ctx, { informe, persona, personaId, topeDiario, venceDias, aclaracion }) {
    exigirPropietario(ctx);
    const i = obtener(informe);
    const p = destino({ persona, personaId });
    if (db.prepare('SELECT 1 FROM permisos_informe WHERE informe_id = ? AND persona_id = ? AND quitado IS NULL').get(i.id, p.id)) throw new ErrorAprobacion(`${p.nombre} ya tiene ese permiso (aunque hoy no valga). Para cambiarlo, quitáselo primero.`, 409);
    const tope = topeDiario == null ? TOPE_DIARIO : Math.trunc(Number(topeDiario));
    if (!(tope >= 1 && tope <= 200)) throw new ErrorAprobacion('El tope diario va de 1 a 200.');
    const dias = venceDias == null ? null : Math.trunc(Number(venceDias));
    if (dias != null && !(dias >= 1 && dias <= 3650)) throw new ErrorAprobacion('El vencimiento va en días.');
    const nota = limpio(aclaracion, 300);
    const id = pedirOk(ctx, ACCION_PERMISO, `permiso para que ${p.nombre} pida "${i.nombre}"`, { informeId: i.id, personaId: p.id, telefono: p.telefono, rolId: p.rol_id, tope, dias }, 'Permiso permanente', [
      `Para: ${p.nombre} (${p.rol}, termina en ${String(p.telefono).slice(-4)})`, nota ? `Ojo: ${nota}` : 'Sin aclaración: si es de otra empresa, acá no lo dice.',
      `Informe: ${i.nombre}`, `Va a recibir: ${i.columnas.join(', ')}`, `Datos personales: ${i.datos_personales}`,
      'De cualquiera que pida, sin consultarte cada vez.', `Solo a su chat privado, hasta ${tope} por día.`,
      dias ? `Vence en ${dias} días.` : 'No vence: lo podés quitar cuando quieras.', 'Lo que ya recibió no se puede recuperar.',
    ]);
    return { id };
  }

  function cerrar(a, estado, motivo) {
    if (!db.prepare("UPDATE aprobaciones SET estado = ?, comentario = ?, decidida = ? WHERE id = ? AND estado = 'pendiente'").run(estado, motivo, reloj(), a.id).changes) return;
    auditar(db, `informe.${estado}`, { actor: 'gateway', detalle: { id: a.id, motivo } });
  }

  /** Qué cambió entre la ficha y el sí, o null. */
  function cambioDesdeLaFicha(a, quien) {
    if (!confirmacion.conAutoridad(quien.personaId, quien.chatId)) return 'quien lo pidió ya no tiene autoridad';
    const d = a.datos;
    if (a.accion === ACCION_INFORME) {
      try { return soloLectura(conectores.obtener(d.conexion_id)) ? null : 'el conector ya no es de solo lectura'; } catch { return 'el conector ya no está'; }
    }
    const p = db.prepare('SELECT telefono, rol_id FROM personas WHERE id = ? AND activa = 1 AND alta_manual = 1').get(d.personaId);
    if (!p || p.telefono !== d.telefono || p.rol_id !== d.rolId) return 'cambió la persona, su número o su rol';
    return db.prepare('SELECT 1 FROM informes WHERE id = ? AND activo = 1').get(d.informeId) ? null : 'el informe ya no está';
  }

  const reglas = {
    reservada: true,
    antesDeAprobar(a, quien) {
      confirmacion.exigir(a, quien, () => cerrar(a, 'vencida', 'pasaron 24 horas sin confirmación'));
      const cambio = cambioDesdeLaFicha(a, quien);
      if (cambio) { cerrar(a, 'rechazada', cambio); throw new ErrorAprobacion(`${a.id} no se aplicó: ${cambio}. Si todavía hace falta, pedilo de nuevo.`, 409); }
    },
  };

  const ejecutores = {
    [ACCION_INFORME]: (d, a) => {
      const id = Number(db.prepare('INSERT INTO informes (nombre, descripcion, conexion_id, consulta, consulta_opciones, columnas, datos_personales, creado_por, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(d.nombre, d.descripcion || null, d.conexion_id, d.consulta, d.consulta_opciones, JSON.stringify(d.columnas), d.datos_personales, a.pedida_por, reloj()).lastInsertRowid);
      auditar(db, 'informe.crear', { actor: String(a.pedida_por), detalle: { id, nombre: d.nombre, columnas: d.columnas, aprobacion: a.id } });
      return `Informe "${d.nombre}" creado. Todavía no lo puede pedir nadie.`;
    },
    [ACCION_PERMISO]: (d, a) => {
      const id = Number(db.prepare('INSERT INTO permisos_informe (informe_id, persona_id, telefono, rol_id, tope_diario, dado_por, dado, vence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(d.informeId, d.personaId, d.telefono, d.rolId, d.tope, a.pedida_por, reloj(), d.dias ? reloj() + d.dias * 86_400_000 : null).lastInsertRowid);
      auditar(db, 'informe.permiso', { actor: String(a.pedida_por), decision: 'permitir', detalle: { id, informe: d.informeId, persona: d.personaId, tope: d.tope, dias: d.dias, aprobacion: a.id } });
      return `${nombreDe(d.personaId)} ya puede pedirlo por su chat privado.`;
    },
  };

  // --- Quitar: cualquier Propietario, en el momento y sin ficha. Lo que todavía no salió, no sale.
  function quitar(permisoId, ctx) {
    db.prepare('UPDATE permisos_informe SET quitado = ?, quitado_por = ? WHERE id = ? AND quitado IS NULL').run(reloj(), ctx.personaId, permisoId);
    db.prepare("UPDATE salida SET estado = 'fallido', error = 'El permiso se quitó.' WHERE estado = 'pendiente' AND id IN (SELECT salida_id FROM entregas_informe WHERE permiso_id = ? AND estado = 'en_cola')").run(permisoId);
    auditar(db, 'informe.quitar_permiso', { actor: String(ctx.personaId), detalle: { id: permisoId } });
    const p = db.prepare('SELECT x.persona_id, i.nombre FROM permisos_informe x JOIN informes i ON i.id = x.informe_id WHERE x.id = ?').get(permisoId);
    bitacora?.anotar({ personaId: ctx.personaId, chatId: ctx.chatId, donde: 'charla', resultado: 'hecho', que: `le quitó a ${nombreDe(p.persona_id)} el permiso de pedir "${p.nombre}"`, ref: `informe:${permisoId}` });
    revisar();
  }

  function quitarPermiso(ctx, { informe, persona = null, personaId = null }) {
    exigirPropietario(ctx);
    const i = obtener(informe);
    const partes = plano(persona).split(/\s+/).filter(Boolean);
    const suyos = db.prepare('SELECT x.id, x.persona_id, p.nombre FROM permisos_informe x JOIN personas p ON p.id = x.persona_id WHERE x.informe_id = ? AND x.quitado IS NULL').all(i.id)
      .filter((x) => (personaId != null ? x.persona_id === Number(personaId) : partes.length && partes.every((w) => plano(x.nombre).split(/\s+/).some((s) => s.startsWith(w)))));
    if (!suyos.length) throw new ErrorAprobacion('Esa persona no tiene ese permiso.', 404);
    if (suyos.length > 1) throw new ErrorAprobacion(`Hay más de una: ${suyos.map((x) => `${x.nombre}, persona_id ${x.persona_id}`).join('; ')}. Repetí con persona_id.`);
    quitar(suyos[0].id, ctx);
    return `${suyos[0].nombre} ya no puede pedir "${i.nombre}".`;
  }

  function quitarInforme(ctx, { informe }) {
    exigirPropietario(ctx);
    const i = obtener(informe);
    for (const x of db.prepare('SELECT id FROM permisos_informe WHERE informe_id = ? AND quitado IS NULL').all(i.id)) quitar(x.id, ctx);
    db.prepare('UPDATE informes SET activo = 0 WHERE id = ?').run(i.id);
    auditar(db, 'informe.quitar', { actor: String(ctx.personaId), detalle: { id: i.id } });
    return `El informe "${i.nombre}" ya no está, y nadie lo puede pedir.`;
  }

  // --- Pedir.
  /** Los permisos que valen ahora: ni quitados ni vencidos, con la misma persona, número y rol que cuando se dieron. */
  const vigentes = (personaId) => db.prepare(`SELECT x.*, i.nombre AS informe, i.descripcion, i.columnas FROM permisos_informe x
    JOIN informes i ON i.id = x.informe_id AND i.activo = 1
    JOIN personas p ON p.id = x.persona_id AND p.activa = 1 AND p.alta_manual = 1 AND p.telefono = x.telefono AND p.rol_id = x.rol_id
    WHERE x.quitado IS NULL AND (x.vence IS NULL OR x.vence > ?) AND x.persona_id = ?`).all(reloj(), personaId ?? -1);
  const vigente = (informeId, personaId) => vigentes(personaId).find((x) => x.informe_id === informeId) ?? null;

  const usadasHoy = (permisoId) => db.prepare("SELECT creada FROM entregas_informe WHERE permiso_id = ? AND estado != 'fallido' AND creada > ?")
    .all(permisoId, reloj() - 26 * 3_600_000).filter((e) => dia(e.creada) === dia(reloj())).length;

  /** Es la persona, escribiendo ahora, en su privado y desde el número completo con el que se le dio el permiso. */
  function exigirPersona(ctx, permiso) {
    if (ctx.chatId !== `${permiso.telefono}@c.us`) throw new ErrorAprobacion('Esto se pide solo por su chat privado con vos.', 403);
    const escribio = db.prepare(`SELECT 1 FROM mensajes WHERE corrida_id = ? AND chat_id = ? AND persona_id = ? AND telefono = ? AND from_me = 0
      AND tipo != 'evento' AND session NOT IN ('interno', 'panel') LIMIT 1`).get(ctx.corridaId ?? -1, ctx.chatId, ctx.personaId, permiso.telefono);
    if (ctx.tipo !== 'orquestador' || !escribio) throw new ErrorAprobacion('Lo tiene que pedir esa persona en un mensaje.', 403);
  }

  function buscar(todas, opcion) {
    const busca = plano(opcion);
    const exactas = todas.filter((o) => o.id === String(opcion ?? '').trim());
    if (exactas.length) return exactas;
    const iguales = todas.filter((o) => plano(o.nombre) === busca);
    if (iguales.length) return iguales;
    const partes = busca.split(/\s+/).filter(Boolean);
    return todas.filter((o) => partes.every((w) => plano(o.nombre).includes(w)));
  }

  async function pedir(ctx, { informe, opcion }) {
    const i = obtener(informe);
    const permiso = vigente(i.id, ctx.personaId);
    if (!permiso) {
      auditar(db, 'informe.pedir', { actor: String(ctx.personaId ?? ''), decision: 'negar', detalle: { informe: i.id } });
      throw new ErrorAprobacion('No tiene permiso para ese informe.', 403);
    }
    exigirPersona(ctx, permiso);
    const hay = buscar(await opciones(i), opcion);
    if (hay.length !== 1) return { elegir: hay.slice(0, 15), total: hay.length };
    const [o] = hay;
    // El lugar en el tope se toma antes de consultar: dos pedidos a la vez no lo pasan.
    if (usadasHoy(permiso.id) >= permiso.tope_diario) {
      pasoElTope(permiso);
      throw new ErrorAprobacion(`Se llegó al tope de ${permiso.tope_diario} por día. Mañana se puede de nuevo.`, 429);
    }
    const id = Number(db.prepare("INSERT INTO entregas_informe (permiso_id, informe_id, persona_id, opcion_id, opcion, corrida_id, estado, creada) VALUES (?, ?, ?, ?, ?, ?, 'armando', ?)")
      .run(permiso.id, i.id, ctx.personaId, o.id, o.nombre, ctx.corridaId, reloj()).lastInsertRowid);
    const fallo = (motivo) => db.prepare("UPDATE entregas_informe SET estado = 'fallido', error = ? WHERE id = ?").run(motivo, id);
    try {
      const lista = await filasPara(i, o.id);
      // Mientras se armaba pudieron quitarle el permiso.
      if (vigente(i.id, ctx.personaId)?.id !== permiso.id) throw new ErrorAprobacion('El permiso ya no vale.', 403);
      if (!lista.length) { fallo('sin filas'); return { vacio: true, opcion: o.nombre }; }
      const archivoId = archivos.guardar({ chatId: CHAT_COPIA, nombre: `${i.nombre} - ${o.nombre}.csv`, datos: aCsv(i.columnas, lista), origen: `informe:${id}` });
      const [salidaId] = salida.encolar({ chatId: `${permiso.telefono}@c.us`, tipo: 'archivo', archivo: { archivoId, epigrafe: null }, corridaId: ctx.corridaId, origen: `informe:${id}` });
      db.prepare("UPDATE entregas_informe SET estado = 'en_cola', filas = ?, archivo_id = ?, salida_id = ? WHERE id = ?").run(lista.length, archivoId, salidaId, id);
      auditar(db, 'informe.entrega', { actor: String(ctx.personaId), rol: ctx.rol?.nombre, decision: 'permitir', detalle: { id, informe: i.id, permiso: permiso.id, opcion: o.id, filas: lista.length, salida: salidaId } });
      return { opcion: o.nombre, filas: lista.length };
    } catch (e) {
      fallo(limpio(e.message, 200));
      throw e instanceof ErrorAprobacion ? e : new ErrorAprobacion('No se pudo armar la lista ahora. Quedó anotado.', 502);
    }
  }

  /** Una vez por día se lo cuenta a quien dio el permiso: pasar el tope es lo único fuera de lo normal. */
  function pasoElTope(permiso) {
    const clave = `informe_tope:${permiso.id}`;
    if (ajustes.get(clave) === dia(reloj())) return;
    ajustes.set(clave, dia(reloj()));
    auditar(db, 'informe.tope', { actor: String(permiso.persona_id), decision: 'negar', detalle: { permiso: permiso.id } });
    avisarA(permiso.dado_por, { origen: `informe:${permiso.id}`, texto: `[tope de informes] ${nombreDe(permiso.persona_id)} llegó a ${permiso.tope_diario} pedidos de "${permiso.informe}" hoy y quiso otro: no salió. Contáselo en simple y ofrecé quitarle el permiso (informes) si no le suena.` });
  }

  /** En cada vuelta del motor: vence lo que nadie confirmó, anota lo que salió y borra la copia. */
  function revisar() {
    const viejos = db.prepare("SELECT * FROM aprobaciones WHERE estado = 'pendiente' AND accion IN (?, ?) AND creada <= ?").all(ACCION_INFORME, ACCION_PERMISO, reloj() - VIGENCIA);
    for (const a of viejos) cerrar(a, 'vencida', 'pasaron 24 horas sin confirmación');
    const listas = db.prepare("SELECT e.*, s.estado AS salio, s.error AS motivo FROM entregas_informe e JOIN salida s ON s.id = e.salida_id WHERE e.estado = 'en_cola' AND s.estado != 'pendiente'").all();
    for (const e of listas) {
      const bien = e.salio === 'enviado';
      db.prepare('UPDATE entregas_informe SET estado = ?, error = ? WHERE id = ?').run(bien ? 'enviado' : 'fallido', e.motivo, e.id);
      archivos.borrar(e.archivo_id);
      auditar(db, `informe.${bien ? 'enviado' : 'fallido'}`, { actor: 'gateway', detalle: { id: e.id, error: e.motivo } });
      const p = db.prepare('SELECT telefono, quitado FROM permisos_informe WHERE id = ?').get(e.permiso_id);
      if (!bien && !p.quitado) despertar({ chatId: `${p.telefono}@c.us`, personaId: e.persona_id, origen: `informe:${e.id}`, texto: `[no se entregó] La lista de "${e.opcion}" no llegó. Contáselo en una línea y que la pida de nuevo.` });
    }
    // Una corrida que se cortó (un reinicio) a mitad de armado no ocupa el tope.
    db.prepare("UPDATE entregas_informe SET estado = 'fallido', error = 'se cortó' WHERE estado = 'armando' AND creada < ?").run(reloj() - 10 * 60_000);
  }

  /** Para el Propietario: qué hay, quién puede y qué se entregó. Sin contenido. */
  function listar() {
    const permisos = db.prepare('SELECT * FROM permisos_informe WHERE informe_id = ? AND quitado IS NULL');
    return db.prepare('SELECT * FROM informes WHERE activo = 1 ORDER BY id').all().map((i) => ({
      nombre: i.nombre, descripcion: i.descripcion, columnas: json(i.columnas, []), datos_personales: i.datos_personales,
      permisos: permisos.all(i.id).map((x) => ({
        persona: nombreDe(x.persona_id), persona_id: x.persona_id, tope_diario: x.tope_diario, hoy: usadasHoy(x.id), dado_por: nombreDe(x.dado_por),
        dado: new Date(x.dado).toISOString(), vence: x.vence ? new Date(x.vence).toISOString() : null, vale: !!vigente(i.id, x.persona_id),
      })),
    }));
  }
  const entregas = () => db.prepare('SELECT e.*, i.nombre AS informe FROM entregas_informe e JOIN informes i ON i.id = e.informe_id ORDER BY e.id DESC LIMIT 50').all()
    .map((e) => ({ fecha: new Date(e.creada).toISOString(), persona: nombreDe(e.persona_id), informe: e.informe, opcion: e.opcion, filas: e.filas, estado: e.estado, error: e.error }));

  return { crear, darPermiso, quitarPermiso, quitarInforme, pedir, vigentes, reglas, ejecutores, revisar, listar, entregas };
}
