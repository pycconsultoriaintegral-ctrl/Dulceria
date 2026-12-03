// Utilidades de respaldo: crear una copia consistente, verificarla y registrar el estado para el panel de la app.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TABLAS = ['remisiones', 'clientes', 'productos', 'pagos', 'usuarios'];

// Abre una copia SOLO PARA LECTURA, revisa su integridad y cuenta lo importante.
export function verificarCopia(archivo) {
  const r = { archivo: path.basename(archivo), ok: false, integridad: null, tablas: {}, ultima_remision: null, bytes: fs.statSync(archivo).size };
  const db = new DatabaseSync(archivo, { readOnly: true });
  try {
    r.integridad = db.prepare('PRAGMA integrity_check').all().map((x) => Object.values(x)[0]).join('; ');
    for (const t of TABLAS) {
      try { r.tablas[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch { r.tablas[t] = null; }
    }
    try { r.ultima_remision = db.prepare('SELECT MAX(fecha) AS f FROM remisiones').get().f ?? null; } catch { /* sin tabla */ }
    r.ok = r.integridad === 'ok' && r.tablas.usuarios > 0;
  } finally { db.close(); }
  return r;
}

// Copia consistente (VACUUM INTO) + verificación + estado.json. Conserva solo las últimas `conservar`.
export function respaldar({ origen, dir, conservar }) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const destino = path.join(dir, `dulceria-${stamp}.db`);
  const escribirEstado = (e) => fs.writeFileSync(path.join(dir, 'estado.json'), JSON.stringify({ fecha: new Date().toISOString(), ...e }));
  try {
    const db = new DatabaseSync(origen, { readOnly: true });
    try {
      if (fs.existsSync(destino)) fs.rmSync(destino); // dos corridas en el mismo minuto
      db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
    } finally { db.close(); }
    const v = verificarCopia(destino);
    if (!v.ok) { fs.rmSync(destino, { force: true }); throw new Error(`La copia no pasó la verificación (${v.integridad})`); }
    const viejos = fs.readdirSync(dir).filter((f) => /^dulceria-.*\.db$/.test(f)).sort().slice(0, -conservar);
    for (const f of viejos) fs.rmSync(path.join(dir, f));
    escribirEstado({ ok: true, ...v });
    return { ok: true, destino, ...v };
  } catch (e) {
    escribirEstado({ ok: false, error: e.message });
    throw e;
  }
}
