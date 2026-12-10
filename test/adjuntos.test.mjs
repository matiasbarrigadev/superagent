// Adjuntos de WhatsApp (videos incluidos) hasta el agente: siempre queda registro, se piden de nuevo a WAHA si el
// evento llegó sin archivo, se bajan a disco por partes con tope, y el agente recibe el archivo también cuando el
// mensaje entra a mitad de una corrida o lo trae del historial.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBase } from '../src/db/index.mjs';
import { crearIngesta } from '../src/wa/webhook.mjs';
import { crearWaha } from '../src/wa/waha.mjs';
import { crearAislamiento } from '../src/claude/aislamiento.mjs';
import { crearAjustes } from '../src/util.mjs';
import { armar, persona, escribe, silencio } from './ayuda.mjs';

const G = '120363000000000077@g.us';
const txt = (r) => (typeof r === 'string' ? r : r?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(r));
const pausa = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// Sin programas de medios: el texto extraído queda vacío y el adjunto, procesado.
const sinMedios = async () => ({ codigo: 1, out: '', err: 'no' });

function videoEnGrupo({ id = 'false_120363000000000077@g.us_3EB0VIDEO1_5491144445555@c.us', media = null } = {}) {
  return {
    event: 'message.any', session: 'default', engine: 'GOWS', me: { id: '5491100000001@c.us', pushName: 'Agente' },
    payload: {
      id, timestamp: 1764010120, from: G, fromMe: false, participant: '5491144445555@c.us', body: '', hasMedia: true, media,
      _data: { Info: { Chat: G, Sender: '5491144445555@s.whatsapp.net', IsGroup: true, ID: '3EB0VIDEO1', Type: 'media', MediaType: 'video', PushName: 'Laura' } },
    },
  };
}

function montarIngesta(waha) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-adj-'));
  const db = abrirBase(':memory:');
  const procesados = [];
  const procesar = crearIngesta({ db, waha, ajustes: crearAjustes(db), config: { dataDir }, alAdjunto: (id) => procesados.push(id), log: silencio });
  return { db, procesar, procesados, dataDir, limpiar: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

test('evento con hasMedia pero sin URL: se pide el mensaje de nuevo a WAHA y el video se baja', async () => {
  const pedidos = [];
  const t = montarIngesta({
    mediaDeMensaje: async (chat, id, sesion) => { pedidos.push([chat, id, sesion]); return { url: 'http://localhost:3000/api/files/default/3EB0VIDEO1.mp4', mimetype: 'video/mp4' }; },
    descargarA: async (url, destino) => { fs.writeFileSync(destino, 'video'); return { tamano: 5, tipo: 'video/mp4' }; },
  });
  assert.equal(await t.procesar(videoEnGrupo({ media: { url: null, mimetype: 'video/mp4' } })), 'guardado');
  await pausa();
  assert.deepEqual(pedidos, [[G, 'false_120363000000000077@g.us_3EB0VIDEO1_5491144445555@c.us', 'default']]);
  const a = t.db.prepare('SELECT * FROM adjuntos').get();
  assert.equal(a.estado, 'listo');
  assert.equal(a.tipo, 'video');
  assert.ok(a.ruta.endsWith('.mp4'));
  assert.equal(fs.readFileSync(a.ruta, 'utf8'), 'video');
  assert.deepEqual(t.procesados, [a.id], 'pasa a procesarse (audio y cuadros)');
  t.limpiar();
});

test('si WAHA no lo puede dar, queda la fila "fallido" con el motivo (y el tipo, aunque no venga el mimetype)', async () => {
  const t = montarIngesta({
    mediaDeMensaje: async () => ({ url: null, error: { message: 'media download failed' } }),
    descargarA: async () => { throw new Error('no debería bajar nada'); },
  });
  await t.procesar(videoEnGrupo({ media: null }));
  await pausa();
  const a = t.db.prepare('SELECT * FROM adjuntos').get();
  assert.equal(a.estado, 'fallido');
  assert.equal(a.tipo, 'video', 'sale de Info.MediaType de GOWS');
  assert.equal(a.procesado, 2, 'el motor no se queda esperando su texto');
  assert.match(a.error, /WAHA no lo bajó \(media download failed\)/);
  t.limpiar();
});

test('si la URL del evento ya venció (404), se pide de nuevo una vez y se baja la nueva', async () => {
  const urls = [];
  const t = montarIngesta({
    mediaDeMensaje: async () => ({ url: 'http://localhost:3000/api/files/default/NUEVA.mp4', mimetype: 'video/mp4' }),
    descargarA: async (url, destino) => {
      urls.push(url);
      if (url.endsWith('VIEJA.mp4')) throw Object.assign(new Error('WAHA no entregó el adjunto (404: ya no lo tiene).'), { status: 404 });
      fs.writeFileSync(destino, 'video'); return { tamano: 5 };
    },
  });
  await t.procesar(videoEnGrupo({ media: { url: 'http://localhost:3000/api/files/default/VIEJA.mp4', mimetype: 'video/mp4' } }));
  await pausa();
  assert.deepEqual(urls.map((u) => path.basename(u)), ['VIEJA.mp4', 'NUEVA.mp4']);
  assert.equal(t.db.prepare('SELECT estado FROM adjuntos').get().estado, 'listo');
  t.limpiar();
});

test('cliente WAHA: el adjunto se baja por partes a disco, con tope (sin dejar archivos a medias) y se pide por mensaje', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-dl-'));
  const pedidos = [];
  const grande = Buffer.alloc(3 * 1024 * 1024, 7);
  const fetch = async (u, o = {}) => {
    pedidos.push(u.replace('http://waha:3000', ''));
    if (u.includes('/messages/')) return new Response(JSON.stringify({ id: 'x', media: { url: 'http://otro-host:3000/api/files/default/V.mp4', mimetype: 'video/mp4' } }));
    // Sin content-length: el tope se controla mientras se baja.
    const cuerpo = new ReadableStream({ start(c) { for (let i = 0; i < 3; i++) c.enqueue(grande.subarray(i * 1024 * 1024, (i + 1) * 1024 * 1024)); c.close(); } });
    return new Response(cuerpo, { headers: { 'content-type': 'video/mp4' } });
  };
  const w = crearWaha({ url: 'http://waha:3000', apiKey: 'k', session: 'default', fetch });
  const m = await w.mediaDeMensaje(G, 'false_x_ABC');
  assert.equal(pedidos.at(-1), `/api/default/chats/${encodeURIComponent(G)}/messages/false_x_ABC?downloadMedia=true`);
  const destino = path.join(dir, 'v.mp4');
  const r = await w.descargarA(m.url, destino);
  assert.equal(pedidos.at(-1), '/api/files/default/V.mp4', 'solo la ruta: el host de WAHA es el interno');
  assert.equal(r.tamano, grande.length);
  assert.equal(fs.statSync(destino).size, grande.length);
  await assert.rejects(w.descargarA(m.url, path.join(dir, 'chico.mp4'), { maxBytes: 2 * 1024 * 1024 }), (e) => e.status === 413 && /tope/.test(e.message));
  assert.deepEqual(fs.readdirSync(dir), ['v.mp4'], 'no queda el .parcial ni el archivo cortado');
  await assert.rejects(w.descargarA('http://waha:3000/api/sessions', path.join(dir, 'x')), /inesperada/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('copiarAdentro copia por partes y no vuelve a copiar lo mismo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cp-'));
  const ais = crearAislamiento({ db: abrirBase(':memory:'), config: { dataDir: dir }, log: silencio });
  const origen = path.join(dir, 'origen.mp4');
  fs.writeFileSync(origen, Buffer.alloc(2_500_000, 3));
  const destino = path.join(dir, 'copia.mp4');
  ais.copiarAdentro(origen, destino, { uid: 1, gid: 1 });
  assert.ok(fs.readFileSync(destino).equals(fs.readFileSync(origen)));
  const antes = fs.statSync(destino).mtimeMs;
  ais.copiarAdentro(origen, destino, { uid: 1, gid: 1 });
  assert.equal(fs.statSync(destino).mtimeMs, antes, 'la misma copia no se rehace');
  fs.writeFileSync(origen, 'otro');
  ais.copiarAdentro(origen, destino, { uid: 1, gid: 1 });
  assert.equal(fs.readFileSync(destino, 'utf8'), 'otro');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('un video que entra mientras el agente procesa le llega con el archivo copiado en su carpeta', async () => {
  let t;
  const resultados = [];
  t = armar({
    correrMedios: sinMedios,
    guion: async (spec, ctx, llamar) => {
      if (!spec.prompt.includes('ordená la lista')) return;
      fs.mkdirSync(spec.rutas.adjuntos, { recursive: true });
      await escribe(t.nucleo, { telefono: '5491111111111', texto: '', media: { mime: 'video/mp4' } });
      await pausa();
      resultados.push(await llamar('responder', { texto: 'Dale, arranco.' }));
      resultados.push(await llamar('responder', { texto: 'Dale, arranco y miro el video.' }));
    },
  });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'ordená la lista' });
  await t.avanzar(46_000);
  const r0 = txt(resultados[0]);
  assert.match(r0, /No lo envié todavía[\s\S]*Dueña: \n {2}\(adjunto: video, en /);
  const ruta = /\(adjunto: video, en ([^;)]+)/.exec(r0)[1].trim();
  assert.ok(ruta.startsWith(t.corridas[0].spec.rutas.adjuntos));
  assert.equal(fs.readFileSync(ruta, 'utf8'), 'archivo de prueba', 'el archivo está en la carpeta de la corrida');
  assert.match(txt(resultados[1]), /Enviado/);
  t.limpiar();
});

test('ampliar_contexto muestra el adjunto con su archivo, y por qué falta si no se pudo bajar', async () => {
  let t;
  const res = [];
  t = armar({
    correrMedios: sinMedios,
    waha: { mediaDeMensaje: async () => null },
    guion: async (spec, ctx, llamar) => {
      if (!spec.prompt.includes('¿viste el video?')) return;
      fs.mkdirSync(spec.rutas.adjuntos, { recursive: true });
      res.push(txt(await llamar('ampliar_contexto', { n: 5 })));
    },
  });
  persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  await escribe(t.nucleo, { telefono: '5491111111111', texto: 'mirá', media: { mime: 'video/mp4' } });
  await t.avanzar(46_000);
  // Uno que WAHA avisó pero no bajó.
  await t.nucleo.ingesta({
    event: 'message.any', session: 'default', me: { id: '5491100000001@c.us' },
    payload: { id: 'false_5491111111111@c.us_SINARCHIVO', timestamp: Math.floor(Date.now() / 1000), from: '5491111111111@c.us', fromMe: false, body: '', hasMedia: true, media: { url: null, mimetype: 'video/mp4' } },
  });
  await t.avanzar(46_000);
  await escribe(t.nucleo, { telefono: '5491111111111', texto: '¿viste el video?' });
  await t.avanzar(46_000);
  assert.ok(res.length, 'la corrida pidió el historial');
  assert.match(res[0], /Dueña \(Propietario\): mirá\n {2}\(adjunto: video, en [^)]+\.mp4\)/);
  assert.match(res[0], /\(adjunto: video, no se pudo descargar: WAHA avisó que había un archivo pero no lo bajó\)/);
  const ruta = /\(adjunto: video, en ([^)]+)\)/.exec(res[0])[1];
  assert.ok(fs.existsSync(ruta));
  t.limpiar();
});

test('el filtro de grupos ve que alguien mandó un archivo (no una línea vacía)', async () => {
  const preguntas = [];
  const t = armar({ correrMedios: sinMedios, guion: () => [], cuentaClaude: { preguntar: async (o) => { preguntas.push(o); return 'NO'; }, usoPlan: async () => null } });
  persona(t.db, { nombre: 'Ana', telefono: '5491122222222', rol: 'Colaborador', verificada: 1 });
  t.db.prepare("INSERT INTO chats (id, tipo, cliente_id, activo, nombre, creado) VALUES (?, 'grupo', 1, 1, 'Equipo', 0)").run(G);
  await escribe(t.nucleo, { telefono: '5491122222222', texto: '', grupo: G, media: { mime: 'video/mp4' } });
  await t.avanzar(46_000);
  assert.equal(preguntas.length, 1);
  assert.match(preguntas[0].texto, />> Ana: {2}\(mandó un archivo: video\/mp4\)/);
  t.limpiar();
});
