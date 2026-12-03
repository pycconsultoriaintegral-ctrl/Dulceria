// Prueba de restauración: abre un respaldo (el último, o el que indiques) y comprueba que está íntegro y tiene datos.
//   docker compose exec respaldo node server/verificar-respaldo.js            → el último de ./respaldos
//   docker compose exec respaldo node server/verificar-respaldo.js /respaldos/dulceria-2026-11-30-04-00.db
import fs from 'node:fs';
import path from 'node:path';
import { verificarCopia } from './respaldo.js';

const dir = process.env.BACKUP_DIR || path.resolve('respaldos');
let archivo = process.argv[2];
if (!archivo) {
  const f = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^dulceria-.*\.db$/.test(x)).sort().at(-1) : null;
  if (!f) { console.error('No hay respaldos para verificar.'); process.exit(1); }
  archivo = path.join(dir, f);
}
const r = verificarCopia(archivo);
console.log(`Archivo: ${r.archivo} (${(r.bytes / 1048576).toFixed(1)} MB)`);
console.log(`Integridad: ${r.integridad}`);
console.log('Contenido:', Object.entries(r.tablas).map(([t, n]) => `${t}=${n}`).join(' · '));
console.log(`Última remisión: ${r.ultima_remision ?? '—'}`);
console.log(r.ok ? 'RESULTADO: OK, el respaldo se puede restaurar.' : 'RESULTADO: PROBLEMA, no confíes en este respaldo.');
process.exit(r.ok ? 0 : 1);
