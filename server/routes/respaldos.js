// Control de respaldos para el administrador: estado de las copias (servidor y Google Drive) y descarga de una copia fresca.
import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db } from '../db.js';
import { wrap } from '../util.js';
import { soloAdmin } from '../auth.js';
import { auditar } from '../auditoria.js';

const router = Router();
const dirRespaldos = () => process.env.BACKUP_DIR || '';
const leerJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const horasDesde = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : null);

router.get('/', soloAdmin, wrap((_req, res) => {
  const dir = dirRespaldos();
  const maxServidor = Number(process.env.BACKUP_ALERTA_HORAS || 13); // se respalda cada 6 h
  const maxDrive = Number(process.env.DRIVE_ALERTA_HORAS || 36); // se sube cada noche
  if (!dir || !fs.existsSync(dir)) return res.json({ disponible: false, alertas: ['El servidor no tiene configurada la carpeta de respaldos.'] });
  const copias = fs.readdirSync(dir).filter((f) => /^dulceria-.*\.db$/.test(f)).sort().reverse()
    .map((f) => { const s = fs.statSync(path.join(dir, f)); return { archivo: f, bytes: s.size, fecha: s.mtime.toISOString() }; });
  const estado = leerJson(path.join(dir, 'estado.json'));
  const drive = leerJson(path.join(dir, 'estado-drive.json'));
  const alertas = [];
  if (!copias.length) alertas.push('Todavía no hay ningún respaldo en el servidor.');
  else if (horasDesde(copias[0].fecha) > maxServidor) alertas.push(`El último respaldo del servidor tiene ${Math.round(horasDesde(copias[0].fecha))} horas: algo está fallando.`);
  if (estado && estado.ok === false) alertas.push(`El último intento de respaldo falló: ${estado.error}`);
  if (!drive) alertas.push('Aún no hay registro de la copia a Google Drive (se programa con cron, ver DEPLOY.md).');
  else if (drive.ok === false) alertas.push(`La última subida a Google Drive falló: ${drive.error ?? 'revisa ~/respaldo-drive.log en el servidor'}`);
  else if (horasDesde(drive.fecha) > maxDrive) alertas.push(`La última copia en Google Drive tiene ${Math.round(horasDesde(drive.fecha))} horas.`);
  res.json({ disponible: true, copias: copias.slice(0, 40), total: copias.length, estado, drive, cada_horas: 6, alertas });
}));

// Copia fresca de la base, ahora mismo, para guardarla en tu computador
router.get('/descargar', soloAdmin, wrap((req, res, next) => {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'copia-')), `dulceria-${stamp}.db`);
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  auditar(req.user, 'descargar_respaldo', 'respaldo', null, path.basename(tmp));
  res.download(tmp, path.basename(tmp), (err) => {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    if (err && !res.headersSent) next(err);
  });
}));

export default router;
