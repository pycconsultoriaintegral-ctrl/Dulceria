// Producto no conforme: se registra lo que no se puede vender (vencido, dañado, mal elaborado…), con su evidencia y la decisión final.
// Registrar descuenta el producto del inventario donde estaba (bodega o carro); lo rechazado a un proveedor queda anotado sin tocar inventario.
import { Router } from 'express';
import { db, tx, ahora, HttpError, moverStock, getConfig } from '../db.js';
import { wrap, n, num, entero } from '../util.js';
import { presentacionDe, aBase } from '../presentaciones.js';
import { leerImagen } from '../soportes.js';
import { auditar } from '../auditoria.js';
import { parseUb, getRuta, exigir, can, puedeUb, nombreUb } from '../scope.js';
import { servirDocumento, cantidad } from '../documentos.js';

const router = Router();
export const CAUSAS = { vencido: 'Vencido', danado: 'Dañado o golpeado', mal_elaborado: 'Mal elaborado', empaque: 'Empaque defectuoso', contaminado: 'Contaminado', otro: 'Otra causa' };
export const DISPOSICIONES = { destruccion: 'Destruir', reproceso: 'Reprocesar', devolucion_proveedor: 'Devolver al proveedor', donacion: 'Donar o consumo interno', otra: 'Otra' };
const MAX_FOTOS = 3;
const num_ = (id) => `NC-${String(id).padStart(6, '0')}`;

router.use((req, _res, next) => (can(req.user, 'no_conformes') || can(req.user, 'inventario') ? next() : next(new HttpError(403, 'No tienes permiso para esto'))));

const SEL = `SELECT nc.*, p.nombre AS producto, p.unidad, us.nombre AS registra, ud.nombre AS dispone, pr.nombre AS proveedor
  FROM no_conformes nc JOIN productos p ON p.id=nc.producto_id LEFT JOIN usuarios us ON us.id=nc.registra_id LEFT JOIN usuarios ud ON ud.id=nc.dispone_id
  LEFT JOIN proveedores pr ON pr.id=nc.proveedor_id`;
const alcanceSql = (u) => (u.alcance === 'todo' ? '1=1' : u.alcance === 'bodega' ? `nc.bodega_id=${Number(u.bodega_id)}` : `nc.registra_id=${Number(u.id)}`);

router.get('/catalogos', (_req, res) => res.json({ causas: CAUSAS, disposiciones: DISPOSICIONES }));

router.get('/', wrap((req, res) => {
  const filtros = [alcanceSql(req.user)];
  if (['abierto', 'cerrado'].includes(req.query.estado)) filtros.push(`nc.estado='${req.query.estado}'`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || '')) filtros.push(`substr(nc.fecha,1,10)>='${req.query.desde}'`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || '')) filtros.push(`substr(nc.fecha,1,10)<='${req.query.hasta}'`);
  res.json(db.prepare(`${SEL} WHERE ${filtros.join(' AND ')} ORDER BY nc.id DESC LIMIT 300`).all().map((x) => ({ ...x, causa_texto: CAUSAS[x.causa] || x.causa })));
}));

function cargar(u, id) {
  const x = db.prepare(`${SEL} WHERE nc.id=? AND ${alcanceSql(u)}`).get(id);
  if (!x) throw new HttpError(404, 'Registro no encontrado');
  x.causa_texto = CAUSAS[x.causa] || x.causa;
  x.disposicion_texto = DISPOSICIONES[x.disposicion] || null;
  x.lugar = x.ubicacion ? nombreUb(x.ubicacion) : null;
  x.fotos = db.prepare('SELECT id, fecha, bytes FROM no_conforme_fotos WHERE nc_id=? ORDER BY id').all(id);
  return x;
}
router.get('/:id', wrap((req, res) => res.json(cargar(req.user, entero(req.params.id)))));

function guardarFoto(ncId, dataUrl, user) {
  const { mime, datos } = leerImagen(dataUrl);
  if (db.prepare('SELECT COUNT(*) AS n FROM no_conforme_fotos WHERE nc_id=?').get(ncId).n >= MAX_FOTOS) throw new HttpError(409, `Máximo ${MAX_FOTOS} fotos por registro`);
  return Number(db.prepare('INSERT INTO no_conforme_fotos (nc_id,fecha,usuario_id,mime,bytes,datos) VALUES (?,?,?,?,?,?)').run(ncId, ahora(), user.id, mime, datos.length, datos).lastInsertRowid);
}
router.post('/:id/foto', wrap((req, res) => {
  const id = entero(req.params.id);
  cargar(req.user, id);
  res.json({ id: guardarFoto(id, req.body.imagen, req.user) });
}));
router.get('/:id/foto/:fid', wrap((req, res) => {
  cargar(req.user, entero(req.params.id));
  const f = db.prepare('SELECT mime, datos FROM no_conforme_fotos WHERE id=? AND nc_id=?').get(entero(req.params.fid), entero(req.params.id));
  if (!f) throw new HttpError(404, 'Foto no encontrada');
  res.setHeader('Content-Type', f.mime); res.setHeader('Cache-Control', 'private, max-age=3600'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(Buffer.from(f.datos));
}));

router.post('/', wrap((req, res) => {
  exigir(can(req.user, 'no_conformes'), 'No tienes permiso para registrar productos no conformes');
  const b = req.body;
  if (!['bodega', 'ruta', 'proveedor'].includes(b.origen)) throw new HttpError(400, 'Indica dónde se detectó (bodega, ruta o proveedor)');
  if (!CAUSAS[b.causa]) throw new HttpError(400, 'Elige la causa');
  const producto = db.prepare('SELECT id FROM productos WHERE id=?').get(Number(b.producto_id));
  if (!producto) throw new HttpError(400, 'Elige el producto');
  const q = aBase(num(b.cantidad, 'Cantidad'), presentacionDe(producto.id, b.presentacion_id));
  if (!(q > 0)) throw new HttpError(400, 'La cantidad debe ser mayor a cero');
  // el vendedor solo reporta lo de su ruta
  let ubicacion = b.origen === 'ruta' && req.user.alcance === 'ruta' ? `R${req.user.ruta_id}` : b.ubicacion;
  if (req.user.alcance === 'ruta' && b.origen !== 'ruta') throw new HttpError(403, 'Desde la ruta solo puedes reportar producto de tu carro');
  let bodegaId = null;
  if (b.origen !== 'proveedor' || ubicacion) {
    const u = parseUb(ubicacion);
    if ((b.origen === 'bodega' && u.tipo !== 'B') || (b.origen === 'ruta' && u.tipo !== 'R')) throw new HttpError(400, 'La ubicación no corresponde al origen');
    exigir(puedeUb(req.user, ubicacion), 'No tienes permiso sobre esa ubicación');
    bodegaId = u.tipo === 'B' ? u.id : getRuta(u.id)?.bodega_id ?? null;
  } else ubicacion = null;
  if (b.origen === 'proveedor' && !bodegaId && req.user.alcance === 'bodega') bodegaId = req.user.bodega_id;
  const fotos = Array.isArray(b.fotos) ? b.fotos.slice(0, MAX_FOTOS) : [];
  let id;
  tx(() => {
    id = Number(db.prepare(`INSERT INTO no_conformes (fecha,origen,ubicacion,bodega_id,producto_id,cantidad,causa,descripcion,proveedor_id,factura,registra_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(ahora(), b.origen, ubicacion, bodegaId, producto.id, q, b.causa, n(b.descripcion), b.proveedor_id ? Number(b.proveedor_id) : null, n(b.factura), req.user.id).lastInsertRowid);
    // lo que ya estaba en inventario sale de él; lo rechazado a un proveedor nunca llegó a entrar
    if (b.origen !== 'proveedor') moverStock({ productoId: producto.id, ubicacion, delta: -q, tipo: 'no_conforme', referencia: num_(id), usuarioId: req.user.id, nota: CAUSAS[b.causa] });
    for (const f of fotos) guardarFoto(id, f, req.user);
  });
  auditar(req.user, 'registrar producto no conforme', 'no_conforme', id, `${num_(id)} · ${CAUSAS[b.causa]} · ${q}`);
  res.json({ id });
}));

// Decisión final (solo quien gestiona el inventario)
router.post('/:id/disponer', wrap((req, res) => {
  exigir(can(req.user, 'inventario'), 'Solo quien gestiona el inventario decide qué se hace con el producto');
  const x = cargar(req.user, entero(req.params.id));
  if (x.estado === 'cerrado') throw new HttpError(409, 'Este registro ya está cerrado');
  if (!DISPOSICIONES[req.body.disposicion]) throw new HttpError(400, 'Elige qué se hizo con el producto');
  if (req.body.disposicion === 'otra' && !n(req.body.nota)) throw new HttpError(400, 'Explica en la nota qué se hizo');
  db.prepare("UPDATE no_conformes SET estado='cerrado', disposicion=?, nota_disposicion=?, dispone_id=?, fecha_disposicion=? WHERE id=?")
    .run(req.body.disposicion, n(req.body.nota), req.user.id, ahora(), x.id);
  auditar(req.user, 'cerrar producto no conforme', 'no_conforme', x.id, `${num_(x.id)} · ${DISPOSICIONES[req.body.disposicion]}`);
  res.json({ ok: true });
}));

router.get('/:id/documento', wrap((req, res) => {
  const x = cargar(req.user, entero(req.params.id));
  const spec = {
    titulo: 'PRODUCTO NO CONFORME', numero: num_(x.id), fecha: x.fecha,
    estado: { texto: x.estado === 'cerrado' ? 'CERRADO' : 'ABIERTO · SIN DISPOSICIÓN', rojo: x.estado !== 'cerrado' },
    datos: [['Origen', x.origen === 'proveedor' ? 'Recepción de proveedor' : x.lugar], ['Producto', x.producto], ['Cantidad', `${cantidad(x.cantidad)} ${x.unidad || 'und'}`], ['Causa', x.causa_texto],
      ...(x.proveedor ? [['Proveedor', x.proveedor]] : []), ...(x.factura ? [['Factura', x.factura]] : []), ['Registró', x.registra],
      ...(x.estado === 'cerrado' ? [['Disposición', x.disposicion_texto], ['Decidió', `${x.dispone} (${(x.fecha_disposicion || '').slice(0, 16)})`]] : [])],
    notas: [...(x.descripcion ? [`Descripción: ${x.descripcion}`] : []), ...(x.nota_disposicion ? [`Observación: ${x.nota_disposicion}`] : [])],
    firmas: ['Reporta', 'Autoriza disposición'],
  };
  servirDocumento(req, res, spec, getConfig(), num_(x.id));
}));

export default router;
