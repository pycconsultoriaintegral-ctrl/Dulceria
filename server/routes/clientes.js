import { Router } from 'express';
import { db, HttpError } from '../db.js';
import { wrap, n, req_, entero, coordenada } from '../util.js';
import { getRuta, puedeRuta, exigir, sqlAlcance } from '../scope.js';
import { auditar } from '../auditoria.js';

const router = Router();
// El saldo que ve cada usuario es el de su alcance (un cliente sin ruta puede deber en varias rutas o bodegas)
export const saldoSQL = (u) => `COALESCE((SELECT SUM(r.total-r.pagado) FROM remisiones r WHERE r.cliente_id=c.id AND r.anulada=0 AND ${sqlAlcance(u, 'r')}),0)`;

// Cada cliente es de una ruta y solo lo ve su vendedor. Quien administra ve todos; el encargado de bodega ve los de las
// rutas de su bodega y los que aún no tienen ruta (para asignarlos). Un vendedor NUNCA ve un cliente sin ruta.
export const sqlClientesVisibles = (u, alias = 'c') => (u.alcance === 'todo' ? '1=1'
  : u.alcance === 'ruta' ? `${alias}.ruta_id=${Number(u.ruta_id)}`
  : `(${alias}.ruta_id IS NULL OR ${alias}.ruta_id IN (SELECT id FROM rutas WHERE bodega_id=${Number(u.bodega_id)}))`);
export function puedeVerCliente(u, c) {
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  if (c.ruta_id ? !puedeRuta(u, c.ruta_id) : u.alcance === 'ruta') throw new HttpError(403, 'Ese cliente es de otra ruta');
}

router.get('/', (req, res) => {
  const u = req.user;
  const cond = sqlClientesVisibles(u);
  res.json(db.prepare(`SELECT c.*, ru.nombre AS ruta, ${saldoSQL(u)} AS saldo FROM clientes c LEFT JOIN rutas ru ON ru.id=c.ruta_id
    WHERE c.activo=1 AND ${cond} ORDER BY c.nombre`).all());
});

router.get('/:id', wrap((req, res) => {
  const c = db.prepare(`SELECT c.*, ${saldoSQL(req.user)} AS saldo FROM clientes c WHERE c.id=?`).get(entero(req.params.id));
  puedeVerCliente(req.user, c);
  c.remisiones = db.prepare(`SELECT id,consecutivo,fecha,total,pagado,tipo_pago,anulada FROM remisiones r WHERE cliente_id=? AND ${sqlAlcance(req.user, 'r')} ORDER BY id DESC LIMIT 50`).all(c.id);
  c.pagos = db.prepare(`SELECT id,fecha,valor,metodo,remision_id,anulado FROM pagos p WHERE cliente_id=? AND remision_id IS NOT NULL AND ${sqlAlcance(req.user, 'p')} ORDER BY id DESC LIMIT 50`).all(c.id);
  res.json(c);
}));

// La ruta del cliente: el vendedor la fija a la suya; encargado y admin pueden elegir (el encargado, solo de su bodega)
function rutaDelCliente(u, valor) {
  if (u.alcance === 'ruta') return u.ruta_id;
  if (valor === undefined || valor === null || valor === '') return null;
  const r = getRuta(Number(valor));
  if (!r) throw new HttpError(400, 'La ruta no existe');
  exigir(puedeRuta(u, r.id), 'Esa ruta pertenece a otra bodega');
  return r.id;
}

// "Paga antes": solo el encargado y el administrador deciden qué clientes deben pagar antes de recibir la mercancía.
// Un vendedor no puede marcar ni desmarcar (quitaría el control), así que su valor se ignora.
const pagaAntesDe = (u, valor) => (u.alcance === 'ruta' || valor === undefined || valor === null ? null : valor ? 1 : 0);

router.post('/', wrap((req, res) => {
  const b = req.body;
  const gps = coordenada(b.lat, b.lng);
  const id = Number(db.prepare('INSERT INTO clientes (nombre,negocio,telefono,direccion,documento,ruta_id,paga_antes,lat,lng) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(req_(b.nombre, 'El nombre es obligatorio'), n(b.negocio), n(b.telefono), n(b.direccion), n(b.documento), rutaDelCliente(req.user, b.ruta_id), pagaAntesDe(req.user, b.paga_antes) ?? 0, gps?.lat ?? null, gps?.lng ?? null).lastInsertRowid);
  if (pagaAntesDe(req.user, b.paga_antes)) auditar(req.user, 'marcar paga antes', 'cliente', id, b.nombre);
  res.json({ id });
}));

// Asigna una ruta a muchos clientes de una vez (administrador y encargados; el vendedor no)
router.post('/ruta-masiva', wrap((req, res) => {
  const u = req.user;
  exigir(u.alcance !== 'ruta', 'Solo quien administra o el encargado de bodega puede asignar rutas');
  const ruta = getRuta(Number(req.body.ruta_id));
  if (!ruta) throw new HttpError(400, 'Elige la ruta');
  exigir(puedeRuta(u, ruta.id), 'Esa ruta pertenece a otra bodega');
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger))];
  if (!ids.length) throw new HttpError(400, 'No hay clientes para asignar');
  if (ids.length > 5000) throw new HttpError(400, 'Máximo 5000 clientes por vez');
  const get = db.prepare('SELECT * FROM clientes WHERE id=?');
  const set = db.prepare('UPDATE clientes SET ruta_id=? WHERE id=?');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      const c = get.get(id);
      if (!c) continue;
      try { puedeVerCliente(u, c); } catch { continue; } // los que no puede ver, no los toca
      set.run(ruta.id, id); n += 1;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  auditar(u, 'asignar ruta masiva', 'cliente', null, `${n} clientes → ${ruta.nombre}`);
  res.json({ ok: true, asignados: n });
}));

// Guarda la ubicación de la tienda (el vendedor toca «Guardar ubicación» estando en la puerta del cliente)
router.post('/:id/ubicacion', wrap((req, res) => {
  const id = entero(req.params.id);
  puedeVerCliente(req.user, db.prepare('SELECT * FROM clientes WHERE id=?').get(id));
  const gps = coordenada(req.body.lat, req.body.lng);
  if (!gps) throw new HttpError(400, 'Ubicación inválida');
  db.prepare('UPDATE clientes SET lat=?, lng=? WHERE id=?').run(gps.lat, gps.lng, id);
  res.json({ ok: true, ...gps });
}));

router.put('/:id', wrap((req, res) => {
  const b = req.body;
  const id = entero(req.params.id);
  const antes = db.prepare('SELECT * FROM clientes WHERE id=?').get(id);
  puedeVerCliente(req.user, antes);
  const pagaAntes = pagaAntesDe(req.user, b.paga_antes);
  db.prepare('UPDATE clientes SET nombre=?,negocio=?,telefono=?,direccion=?,documento=?,ruta_id=?,activo=COALESCE(?,activo),paga_antes=COALESCE(?,paga_antes) WHERE id=?')
    .run(req_(b.nombre, 'El nombre es obligatorio'), n(b.negocio), n(b.telefono), n(b.direccion), n(b.documento),
      rutaDelCliente(req.user, b.ruta_id), req.user.alcance === 'todo' && b.activo !== undefined ? Number(b.activo) : null, pagaAntes, id);
  if (pagaAntes !== null && pagaAntes !== antes.paga_antes) auditar(req.user, pagaAntes ? 'marcar paga antes' : 'quitar paga antes', 'cliente', id, antes.nombre);
  res.json({ ok: true });
}));

export default router;
