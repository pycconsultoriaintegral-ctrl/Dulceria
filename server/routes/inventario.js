// Inventario por ubicación (bodegas y rutas), cargue/devolución de rutas, ajustes, kardex y traslados entre bodegas
import { Router } from 'express';
import { db, tx, ahora, HttpError, moverStock, getStock, getConfig } from '../db.js';
import { insertarCargue, despacharCargue } from './cargues.js';
import { wrap, n, num, entero } from '../util.js';
import { presentacionDe, aBase, presentacionesDe } from '../presentaciones.js';
import { B, R, parseUb, getRuta, getBodega, nombreUb, exigir, can, puedeBodega, puedeRuta, puedeUb } from '../scope.js';

const router = Router();

// ---------- Consulta ----------
// ?ub=B1|R3 -> existencias de una ubicación;  ?ub=resumen -> totales por bodega y en rutas (admin/encargado)
router.get('/inventario', wrap((req, res) => {
  const u = req.user;
  const ub = req.query.ub || (u.alcance === 'ruta' ? R(u.ruta_id) : u.alcance === 'bodega' ? B(u.bodega_id) : 'resumen');
  const verCosto = can(u, 'ver_costos');
  if (ub === 'resumen') {
    exigir(can(u, 'inventario'));
    const bodegas = db.prepare('SELECT id, nombre FROM bodegas WHERE activa=1 ORDER BY nombre').all().filter((b) => puedeBodega(u, b.id));
    const idsB = new Set(bodegas.map((b) => b.id));
    const rutaBodega = new Map(db.prepare('SELECT id, bodega_id FROM rutas').all().map((r) => [r.id, r.bodega_id]));
    const prods = db.prepare('SELECT id,codigo,nombre,unidad,costo,stock_minimo FROM productos WHERE activo=1 ORDER BY nombre').all();
    const filas = new Map(prods.map((p) => [p.id, { ...p, por_bodega: {}, en_rutas: 0, total: 0 }]));
    for (const s of db.prepare('SELECT producto_id, ubicacion, cantidad FROM stock WHERE cantidad<>0').all()) {
      const f = filas.get(s.producto_id);
      if (!f) continue;
      const { tipo, id } = parseUb(s.ubicacion);
      if (tipo === 'B' && idsB.has(id)) { f.por_bodega[id] = s.cantidad; f.total += s.cantidad; }
      else if (tipo === 'R' && idsB.has(rutaBodega.get(id))) { f.en_rutas += s.cantidad; f.total += s.cantidad; }
    }
    const pres = presentacionesDe([...filas.keys()]);
    return res.json({ ub: 'resumen', bodegas, productos: [...filas.values()].map((f) => { if (!verCosto) delete f.costo; f.presentaciones = pres.get(f.id) ?? []; return f; }) });
  }
  const p = parseUb(ub);
  exigir(puedeUb(u, ub), 'No tienes permiso sobre esa ubicación');
  const info = p.tipo === 'B' ? getBodega(p.id) : getRuta(p.id);
  if (!info) throw new HttpError(404, 'Ubicación no encontrada');
  const productos = db.prepare(`SELECT p.id,p.codigo,p.nombre,p.unidad,p.costo,p.stock_minimo, COALESCE(s.cantidad,0) AS cantidad
    FROM productos p LEFT JOIN stock s ON s.producto_id=p.id AND s.ubicacion=? WHERE p.activo=1 ORDER BY p.nombre`).all(ub);
  if (!verCosto) for (const x of productos) delete x.costo;
  const presU = presentacionesDe(productos.map((x) => x.id));
  for (const x of productos) x.presentaciones = presU.get(x.id) ?? [];
  res.json({ ub, tipo: p.tipo, nombre: nombreUb(ub), bodega_id: p.tipo === 'B' ? p.id : info.bodega_id, productos });
}));

// ---------- Cargue y devolución de una ruta ----------
// Cargue: de la bodega de la ruta -> ruta. Devolución: ruta -> su bodega.
router.post('/inventario/cargue', wrap((req, res) => {
  const { ruta_id, sentido, items } = req.body;
  exigir(can(req.user, 'inventario'));
  if (!['cargue', 'devolucion'].includes(sentido)) throw new HttpError(400, 'Sentido inválido');
  const ruta = getRuta(Number(ruta_id));
  if (!ruta) throw new HttpError(400, 'Ruta inválida');
  exigir(puedeRuta(req.user, ruta.id), 'Esa ruta pertenece a otra bodega');
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Agrega al menos un producto');
  let cargueId = null;
  if (sentido === 'cargue') {
    // Con la autorización activada, el cargue directo se bloquea: hay que solicitarlo y que Tesorería lo autorice
    if (getConfig().exigir_autorizacion_cargue === '1') throw new HttpError(409, 'Los cargues necesitan autorización de Tesorería y Cartera: usa «Solicitar cargue»');
    // Cada cargue deja su remisión de traslado como soporte de la entrega
    tx(() => { cargueId = insertarCargue({ ruta, items, usuarioId: req.user.id, nota: req.body.nota, estado: 'autorizado' }); despacharCargue(cargueId, req.user.id); });
    return res.json({ ok: true, cargue_id: cargueId });
  }
  tx(() => {
    const ref = `DV-${ruta.id}-${ahora().slice(0, 10)}`;
    const desde = R(ruta.id);
    const hacia = B(ruta.bodega_id);
    for (const i of items) {
      const q = aBase(num(i.cantidad, 'Cantidad'), presentacionDe(Number(i.producto_id), i.presentacion_id));
      if (q <= 0) continue;
      moverStock({ productoId: i.producto_id, ubicacion: desde, delta: -q, tipo: sentido, referencia: ref, usuarioId: req.user.id });
      moverStock({ productoId: i.producto_id, ubicacion: hacia, delta: q, tipo: sentido, referencia: ref, usuarioId: req.user.id });
    }
  });
  res.json({ ok: true });
}));

// ---------- Ajuste por conteo físico ----------
router.post('/inventario/ajuste', wrap((req, res) => {
  const { producto_id, ub, cantidad_real, nota } = req.body;
  exigir(can(req.user, 'inventario'));
  parseUb(ub);
  exigir(puedeUb(req.user, ub), 'No tienes permiso sobre esa ubicación');
  // la cantidad contada puede venir en una presentación (ej. 130 estibas); el inventario queda en unidades base
  const real = aBase(num(cantidad_real, 'Cantidad real'), presentacionDe(Number(producto_id), req.body.presentacion_id));
  if (real < 0) throw new HttpError(400, 'La cantidad no puede ser negativa');
  tx(() => {
    const delta = real - getStock(producto_id, ub);
    if (delta !== 0) moverStock({ productoId: producto_id, ubicacion: ub, delta, tipo: 'ajuste', referencia: 'AJ', usuarioId: req.user.id, nota: n(nota) });
  });
  res.json({ ok: true });
}));

// ---------- Kardex ----------
router.get('/inventario/kardex/:productoId', wrap((req, res) => {
  const u = req.user;
  exigir(can(u, 'inventario'));
  const pid = entero(req.params.productoId);
  let filtro = '';
  const params = [pid];
  if (req.query.ub) {
    parseUb(req.query.ub);
    exigir(puedeUb(u, req.query.ub), 'No tienes permiso sobre esa ubicación');
    filtro = 'AND m.ubicacion=?';
    params.push(req.query.ub);
  } else if (u.alcance === 'bodega') {
    // el encargado ve solo los movimientos de su bodega y de las rutas de su bodega
    const ubs = [B(u.bodega_id), ...db.prepare('SELECT id FROM rutas WHERE bodega_id=?').all(u.bodega_id).map((r) => R(r.id))];
    filtro = `AND m.ubicacion IN (${ubs.map(() => '?').join(',')})`;
    params.push(...ubs);
  }
  const filas = db.prepare(`SELECT m.*, u.nombre AS usuario FROM movimientos m LEFT JOIN usuarios u ON u.id=m.usuario_id
    WHERE m.producto_id=? ${filtro} ORDER BY m.id DESC LIMIT 400`).all(...params);
  res.json(filas.map((m) => ({ ...m, ubicacion_nombre: nombreUb(m.ubicacion) })));
}));

// Kardex general: todos los movimientos de inventario con el saldo de cada producto en cada lugar, dentro del alcance del usuario
export function consultarKardex(u, q, limite = 1000) {
  exigir(can(u, 'inventario'));
  let ubs = null;
  if (u.alcance === 'bodega') ubs = [B(u.bodega_id), ...db.prepare('SELECT id FROM rutas WHERE bodega_id=?').all(u.bodega_id).map((r) => R(r.id))];
  else if (u.alcance === 'ruta') ubs = [R(u.ruta_id)];
  const params = ubs ? [...ubs] : [];
  const alcance = ubs ? `m.ubicacion IN (${ubs.map(() => '?').join(',')})` : '1=1';
  const filtros = ['substr(fecha,1,10) BETWEEN ? AND ?'];
  params.push(q.desde || '0000-01-01', q.hasta || '9999-12-31');
  if (q.ub) { parseUb(q.ub); exigir(puedeUb(u, q.ub), 'No tienes permiso sobre esa ubicación'); filtros.push('ubicacion=?'); params.push(q.ub); }
  if (q.producto_id) { filtros.push('producto_id=?'); params.push(entero(q.producto_id)); }
  if (q.q) { filtros.push('producto LIKE ?'); params.push(`%${String(q.q).slice(0, 60)}%`); }
  if (q.tipo) { filtros.push('tipo=?'); params.push(String(q.tipo)); }
  // el saldo se calcula sobre todo el historial de cada producto y lugar; los filtros solo recortan lo que se muestra
  const filas = db.prepare(`SELECT * FROM (SELECT m.id, m.fecha, m.producto_id, p.nombre AS producto, p.codigo, m.ubicacion, m.tipo, m.cantidad, m.costo, m.referencia, m.nota, us.nombre AS usuario,
      SUM(m.cantidad) OVER (PARTITION BY m.producto_id, m.ubicacion ORDER BY m.id) AS saldo
    FROM movimientos m JOIN productos p ON p.id=m.producto_id LEFT JOIN usuarios us ON us.id=m.usuario_id WHERE ${alcance})
    WHERE ${filtros.join(' AND ')} ORDER BY id DESC LIMIT ${Number(limite) + 1}`).all(...params);
  const nombres = new Map();
  const nombre = (ub) => { if (!nombres.has(ub)) nombres.set(ub, nombreUb(ub)); return nombres.get(ub); };
  const truncado = filas.length > limite;
  return { truncado, filas: filas.slice(0, limite).map((m) => ({ ...m, lugar: nombre(m.ubicacion) })) };
}
router.get('/inventario/movimientos', wrap((req, res) => {
  const r = consultarKardex(req.user, req.query, 1000);
  const tipos = db.prepare('SELECT DISTINCT tipo FROM movimientos ORDER BY tipo').all().map((x) => x.tipo);
  res.json({ ...r, tipos });
}));

export default router;
