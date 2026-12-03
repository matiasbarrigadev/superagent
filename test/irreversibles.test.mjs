// Lo irreversible (push, merge, deploy, borrados) queda en la auditoría, que no se poda, con quién pidió la corrida.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { armar, persona } from './ayuda.mjs';
import { esIrreversible } from '../src/servicios/actividad.mjs';

test('reconoce los comandos irreversibles y deja pasar los demás', () => {
  for (const c of ['git push origin main', 'cd repo && git push', 'gh pr merge 12 --squash', 'vercel deploy --prod', 'npx vercel --prod', 'railway up', 'npm publish', 'rm -rf build', 'psql -c "DROP TABLE x"'])
    assert.ok(esIrreversible(c), c);
  for (const c of ['git status', 'git commit -m "push the button"', 'gh pr create', 'vercel whoami', 'rm archivo.txt', 'ls -la'])
    assert.ok(!esIrreversible(c), c);
});

test('un push queda en la auditoría con quién lo pidió', () => {
  const t = armar();
  const duena = persona(t.db, { nombre: 'Dueña', telefono: '5491111111111', rol: 'Propietario', verificada: 1 });
  const id = Number(t.db.prepare("INSERT INTO corridas (tipo, chat_id, persona_id, persona_origen, rol, estado, inicio) VALUES ('trabajo', '5491111111111@c.us', ?, ?, 'Propietario', 'corriendo', 0)").run(duena, duena).lastInsertRowid);
  t.nucleo.actividad.registrar(id, { tipo: 'herramienta', nombre: 'Bash', entrada: { command: 'git push origin portada-nueva' }, ref: 'x1' });
  t.nucleo.actividad.registrar(id, { tipo: 'herramienta', nombre: 'Bash', entrada: { command: 'git status' }, ref: 'x2' });
  const filas = t.db.prepare("SELECT actor, rol, detalle FROM auditoria WHERE accion = 'accion.irreversible'").all();
  assert.equal(filas.length, 1);
  assert.equal(filas[0].actor, String(duena));
  assert.match(filas[0].detalle, /git push origin portada-nueva/);
  t.limpiar();
});
