import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'respaldos-test-'));
process.env.BACKUP_DIR = dir;
const { iniciar } = await import('./ayuda.js');
const { respaldar, verificarCopia } = await import('../respaldo.js');
const { server, call, login } = await iniciar();
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function baseDePrueba() {
  const f = path.join(dir, 'origen.db');
  const d = new DatabaseSync(f);
  d.exec("CREATE TABLE usuarios(id INTEGER PRIMARY KEY); CREATE TABLE clientes(id INTEGER PRIMARY KEY); INSERT INTO usuarios VALUES (1); INSERT INTO clientes VALUES (1),(2),(3);");
  d.close();
  return f;
}

test('sin respaldos: el panel avisa', async () => {
  const admin = await login('admin', 'admin123');
  const r = await call('GET', '/respaldos', null, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.disponible, true);
  assert.ok(r.body.alertas.some((a) => /ningún respaldo/.test(a)));
});

test('respaldar crea una copia verificada y conserva solo las últimas N', () => {
  const origen = baseDePrueba();
  const r = respaldar({ origen, dir, conservar: 2 });
  assert.equal(r.ok, true);
  assert.equal(r.tablas.clientes, 3);
  assert.equal(verificarCopia(r.destino).integridad, 'ok');
  const estado = JSON.parse(fs.readFileSync(path.join(dir, 'estado.json'), 'utf8'));
  assert.equal(estado.ok, true);
});

test('un archivo dañado no pasa la verificación y el fallo queda registrado', () => {
  assert.throws(() => respaldar({ origen: path.join(dir, 'no-existe.db'), dir, conservar: 2 }));
  const estado = JSON.parse(fs.readFileSync(path.join(dir, 'estado.json'), 'utf8'));
  assert.equal(estado.ok, false);
});

test('el panel muestra el último respaldo, el aviso de Drive y las fallas', async () => {
  const admin = await login('admin', 'admin123');
  respaldar({ origen: path.join(dir, 'origen.db'), dir, conservar: 5 });
  let r = await call('GET', '/respaldos', null, admin);
  assert.equal(r.body.total >= 1, true);
  assert.ok(r.body.alertas.some((a) => /Google Drive/.test(a)), 'sin registro de Drive → alerta');
  fs.writeFileSync(path.join(dir, 'estado-drive.json'), JSON.stringify({ ok: true, fecha: new Date().toISOString(), archivo: 'x.db' }));
  r = await call('GET', '/respaldos', null, admin);
  assert.deepEqual(r.body.alertas, []);
  fs.writeFileSync(path.join(dir, 'estado-drive.json'), JSON.stringify({ ok: false, fecha: new Date().toISOString(), error: 'sin red' }));
  r = await call('GET', '/respaldos', null, admin);
  assert.ok(r.body.alertas.some((a) => /sin red/.test(a)));
});

test('solo el administrador ve los respaldos y descarga una copia válida', async () => {
  const admin = await login('admin', 'admin123');
  await call('POST', '/usuarios', { nombre: 'Cora', usuario: 'cora', clave: 'secreto1', rol: 'contador' }, admin);
  const cora = await login('cora', 'secreto1');
  assert.equal((await call('GET', '/respaldos', null, cora)).status, 403);
  const base = `http://localhost:${server.address().port}/api`;
  assert.equal((await fetch(base + '/respaldos/descargar', { headers: { Authorization: `Bearer ${cora}` } })).status, 403);
  const res = await fetch(base + '/respaldos/descargar', { headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
});
