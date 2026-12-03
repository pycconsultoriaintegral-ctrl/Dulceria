import fs from 'node:fs';
import path from 'node:path';
import { respaldar } from './respaldo.js';

// Copia consistente de la base (VACUUM INTO), la verifica y conserva solo las últimas N.
// Abre la base SOLO PARA LECTURA y nunca la crea: este proceso corre como root en su propio contenedor, y si creara
// la base (o sus archivos -wal/-shm) quedarían a nombre de root y la app, que corre como usuario normal, no podría escribir.
const origen = process.env.DB_FILE || path.resolve('data/dulceria.db');
const dir = process.env.BACKUP_DIR || path.resolve('respaldos');
const conservar = Number(process.env.BACKUP_KEEP || 40); // cada 6 h → unos 10 días
if (!fs.existsSync(origen)) {
  console.log(`Aún no hay base de datos en ${origen}: no hay nada que respaldar.`);
  process.exit(0);
}
try {
  const r = respaldar({ origen, dir, conservar });
  console.log(`Respaldo creado y verificado: ${r.destino} · ${r.tablas.remisiones} remisiones, ${r.tablas.clientes} clientes (se conservan ${conservar})`);
} catch (e) {
  console.error('FALLÓ el respaldo:', e.message);
  process.exit(1); // el bucle del contenedor lo reintenta en el siguiente turno; el estado queda registrado
}
