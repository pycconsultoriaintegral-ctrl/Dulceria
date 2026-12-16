// Caja de Tesorería y Cartera: recibos de caja por el efectivo que entregan los vendedores, recibos de abono de clientes
// y el cierre de caja de cada auxiliar. Todo se puede imprimir (hoja carta, tirilla o impresora térmica).
import { Router } from 'express';
import { db, tx, ahora, HttpError, getConfig } from '../db.js';
import { wrap, n, num, entero, r2 } from '../util.js';
import { auditar } from '../auditoria.js';
import { exigir, can, getRuta, puedeRuta, sqlAlcance } from '../scope.js';
import { servirDocumento, dinero } from '../documentos.js';

const router = Router();
const numRC = (id) => `RC-${String(id).padStart(6, '0')}`;
const numCC = (id) => `CC-${String(id).padStart(6, '0')}`;
const conCaja = (req, _res, next) => (can(req.user, 'recibir_caja') ? next() : next(new HttpError(403, 'No tienes permiso para manejar la caja')));
const verTodo = (u) => can(u, 'administrar');

// Recibo del abono de un cliente (lo puede imprimir quien cobró o quien tenga alcance sobre esa ruta)
router.get('/abonos/:pagoId/documento', wrap((req, res) => {
  exigir(can(req.user, 'vender') || can(req.user, 'recibir_caja'), 'No tienes permiso para esto');
  const p = db.prepare(`SELECT p.*, c.nombre AS cliente, c.documento, r.consecutivo, us.nombre AS recibio, ru.nombre AS ruta
    FROM pagos p JOIN clientes c ON c.id=p.cliente_id LEFT JOIN remisiones r ON r.id=p.remision_id LEFT JOIN usuarios us ON us.id=p.usuario_id LEFT JOIN rutas ru ON ru.id=p.ruta_id
    WHERE p.id=? AND ${sqlAlcance(req.user, 'p')}`).get(entero(req.params.pagoId));
  if (!p) throw new HttpError(404, 'Pago no encontrado');
  const cfg = getConfig();
  const spec = {
    titulo: 'RECIBO DE CAJA', numero: `AB-${String(p.id).padStart(6, '0')}`, fecha: p.fecha,
    estado: p.anulado ? { texto: 'ANULADO', rojo: true } : null,
    datos: [['Recibimos de', p.cliente], ...(p.documento ? [['Cédula/NIT', p.documento]] : []), ['Concepto', p.remision_id ? `Abono a la remisión ${cfg.prefijo || 'R'}-${String(p.consecutivo).padStart(6, '0')}` : 'Pago'],
      ['Forma de pago', p.metodo === 'efectivo' ? 'Efectivo' : 'Transferencia'], ['Recibió', p.recibio], ...(p.ruta ? [['Ruta', p.ruta]] : [])],
    totales: [['Valor recibido', dinero(p.valor)]], notas: p.nota ? [`Nota: ${p.nota}`] : [], firmas: ['Recibí (quien cobra)', 'Pagó (cliente)'],
    pie: 'Este recibo soporta el pago recibido.',
  };
  servirDocumento(req, res, spec, cfg, `abono-${p.id}`);
}));

router.use(conCaja);

// Cierres de vendedores con efectivo entregado y todavía sin recibo de caja (últimos 30 días)
router.get('/pendientes', wrap((_req, res) => {
  res.json(db.prepare(`SELECT c.id, c.fecha, c.ruta_id, ru.nombre AS ruta, us.nombre AS vendedor, c.esperado, c.entregado, c.diferencia
    FROM cierres c JOIN rutas ru ON ru.id=c.ruta_id LEFT JOIN usuarios us ON us.id=c.usuario_id
    WHERE c.entregado > 0 AND c.fecha >= date(?, '-30 days')
      AND NOT EXISTS (SELECT 1 FROM recibos_caja r WHERE r.cierre_id=c.id AND r.anulado=0)
    ORDER BY c.fecha DESC, ru.nombre`).all(ahora().slice(0, 10)));
}));

const SEL = `SELECT r.*, ru.nombre AS ruta, us.nombre AS recibe FROM recibos_caja r JOIN rutas ru ON ru.id=r.ruta_id JOIN usuarios us ON us.id=r.recibe_id`;
const propios = (u, a = 'r') => (verTodo(u) ? '1=1' : `${a}.recibe_id=${Number(u.id)}`);

router.get('/recibos', wrap((req, res) => {
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : ahora().slice(0, 10);
  res.json(db.prepare(`${SEL} WHERE substr(r.fecha,1,10)=? AND ${propios(req.user)} ORDER BY r.id DESC`).all(fecha));
}));

router.post('/recibos', wrap((req, res) => {
  const b = req.body;
  let ruta, cierre = null;
  if (b.cierre_id) {
    cierre = db.prepare('SELECT * FROM cierres WHERE id=?').get(entero(b.cierre_id));
    if (!cierre || !cierre.ruta_id) throw new HttpError(404, 'Cierre no encontrado');
    if (db.prepare('SELECT 1 FROM recibos_caja WHERE cierre_id=? AND anulado=0').get(cierre.id)) throw new HttpError(409, 'Ese cierre ya tiene su recibo de caja');
    ruta = getRuta(cierre.ruta_id);
  } else ruta = getRuta(Number(b.ruta_id));
  if (!ruta) throw new HttpError(400, 'Elige la ruta');
  exigir(puedeRuta(req.user, ruta.id), 'No tienes permiso sobre esa ruta');
  const valor = b.valor === undefined || b.valor === '' ? cierre?.entregado : num(b.valor, 'Valor');
  if (!(valor > 0)) throw new HttpError(400, 'El valor debe ser mayor a cero');
  const concepto = cierre ? `Efectivo entregado del cierre del ${cierre.fecha}` : 'Entrega de efectivo';
  const id = Number(db.prepare('INSERT INTO recibos_caja (fecha,ruta_id,cierre_id,valor,concepto,nota,recibe_id) VALUES (?,?,?,?,?,?,?)')
    .run(ahora(), ruta.id, cierre?.id ?? null, r2(valor), concepto, n(b.nota), req.user.id).lastInsertRowid);
  const dif = cierre ? r2(valor - cierre.entregado) : 0;
  auditar(req.user, dif ? 'recibo de caja con diferencia' : 'recibo de caja', 'recibo_caja', id, `${numRC(id)} · Ruta ${ruta.nombre} · ${dinero(valor)}${dif ? ` · difiere del cierre en ${dinero(dif)}` : ''}`);
  res.json({ id });
}));

router.post('/recibos/:id/anular', wrap((req, res) => {
  const r = db.prepare(`${SEL} WHERE r.id=? AND ${propios(req.user)}`).get(entero(req.params.id));
  if (!r) throw new HttpError(404, 'Recibo no encontrado');
  if (r.anulado) throw new HttpError(409, 'El recibo ya está anulado');
  if (r.cierre_caja_id) throw new HttpError(409, 'El recibo ya está en un cierre de caja: no se puede anular');
  const motivo = n(req.body.motivo);
  if (!motivo) throw new HttpError(400, 'Escribe el motivo de la anulación');
  db.prepare('UPDATE recibos_caja SET anulado=1, motivo_anulacion=? WHERE id=?').run(motivo, r.id);
  auditar(req.user, 'anular recibo de caja', 'recibo_caja', r.id, `${numRC(r.id)} · ${dinero(r.valor)} · ${motivo}`);
  res.json({ ok: true });
}));

function specRecibo(r, cierre) {
  return {
    titulo: 'RECIBO DE CAJA', numero: numRC(r.id), fecha: r.fecha, estado: r.anulado ? { texto: 'ANULADO', rojo: true } : null,
    datos: [['Recibimos de', `Ruta ${r.ruta}`], ['Concepto', r.concepto], ['Recibió', r.recibe],
      ...(cierre ? [['Efectivo del cierre', dinero(cierre.entregado)], ['Esperado por el sistema', dinero(cierre.esperado)]] : [])],
    totales: [['Valor recibido', dinero(r.valor)]],
    notas: [...(r.nota ? [`Nota: ${r.nota}`] : []), ...(r.anulado ? [`Anulado: ${r.motivo_anulacion}`] : [])],
    firmas: ['Entrega (vendedor)', `Recibe (${r.recibe})`], pie: 'Recibo de caja de Tesorería y Cartera.',
  };
}
router.get('/recibos/:id/documento', wrap((req, res) => {
  const r = db.prepare(`${SEL} WHERE r.id=? AND ${propios(req.user)}`).get(entero(req.params.id));
  if (!r) throw new HttpError(404, 'Recibo no encontrado');
  const cierre = r.cierre_id ? db.prepare('SELECT * FROM cierres WHERE id=?').get(r.cierre_id) : null;
  servirDocumento(req, res, specRecibo(r, cierre), getConfig(), numRC(r.id));
}));

// ---------- Cierre de caja del auxiliar ----------
const sinCerrar = (u) => db.prepare(`${SEL} WHERE r.cierre_caja_id IS NULL AND r.anulado=0 AND r.recibe_id=? ORDER BY r.id`).all(u.id);
router.get('/cierre-actual', wrap((req, res) => {
  const recibos = sinCerrar(req.user);
  res.json({ recibos, cantidad: recibos.length, total: r2(recibos.reduce((a, r) => a + r.valor, 0)) });
}));
router.post('/cierre', wrap((req, res) => {
  const recibos = sinCerrar(req.user);
  if (!recibos.length) throw new HttpError(400, 'No tienes recibos pendientes de cerrar');
  const contado = num(req.body.contado, 'Efectivo contado');
  if (contado < 0) throw new HttpError(400, 'El efectivo contado no puede ser negativo');
  const total = r2(recibos.reduce((a, r) => a + r.valor, 0));
  const diferencia = r2(contado - total);
  if (diferencia !== 0 && !n(req.body.nota)) throw new HttpError(400, 'Hay diferencia entre lo recibido y lo contado: escribe una nota que la explique');
  let id;
  tx(() => {
    id = Number(db.prepare('INSERT INTO cierres_caja (fecha,usuario_id,recibos,total,contado,diferencia,nota) VALUES (?,?,?,?,?,?,?)').run(ahora(), req.user.id, recibos.length, total, r2(contado), diferencia, n(req.body.nota)).lastInsertRowid);
    db.prepare(`UPDATE recibos_caja SET cierre_caja_id=? WHERE cierre_caja_id IS NULL AND anulado=0 AND recibe_id=?`).run(id, req.user.id);
  });
  auditar(req.user, diferencia ? 'cierre de caja con diferencia' : 'cierre de caja', 'cierre_caja', id, `${numCC(id)} · ${recibos.length} recibos · ${dinero(total)} · contado ${dinero(contado)}`);
  res.json({ id, diferencia });
}));
const SELC = 'SELECT c.*, us.nombre AS auxiliar FROM cierres_caja c JOIN usuarios us ON us.id=c.usuario_id';
router.get('/cierres', wrap((req, res) => {
  res.json(db.prepare(`${SELC} WHERE ${verTodo(req.user) ? '1=1' : `c.usuario_id=${Number(req.user.id)}`} ORDER BY c.id DESC LIMIT 60`).all());
}));
router.get('/cierres/:id/documento', wrap((req, res) => {
  const c = db.prepare(`${SELC} WHERE c.id=? AND ${verTodo(req.user) ? '1=1' : `c.usuario_id=${Number(req.user.id)}`}`).get(entero(req.params.id));
  if (!c) throw new HttpError(404, 'Cierre de caja no encontrado');
  const recibos = db.prepare(`${SEL} WHERE r.cierre_caja_id=? ORDER BY r.id`).all(c.id);
  const spec = {
    titulo: 'CIERRE DE CAJA', numero: numCC(c.id), fecha: c.fecha,
    datos: [['Auxiliar', c.auxiliar], ['Recibos incluidos', String(c.recibos)], ['Período', `${(recibos[0]?.fecha || c.fecha).slice(0, 16)} a ${c.fecha.slice(0, 16)}`]],
    tabla: { cols: [{ t: 'Recibo', w: 2 }, { t: 'Ruta', w: 3 }, { t: 'Hora', w: 1.5 }, { t: 'Valor', w: 2, a: 'r' }], filas: recibos.map((r) => [numRC(r.id), `Ruta ${r.ruta}`, r.fecha.slice(11, 16), dinero(r.valor)]) },
    totales: [['Total recibido', dinero(c.total)], ['Efectivo contado', dinero(c.contado)], ['Diferencia', dinero(c.diferencia)]],
    notas: c.nota ? [`Nota: ${c.nota}`] : [], firmas: [`Auxiliar (${c.auxiliar})`, 'Revisó (Tesorería)'],
  };
  servirDocumento(req, res, spec, getConfig(), numCC(c.id));
}));

export default router;
