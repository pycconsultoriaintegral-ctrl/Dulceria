// Cargues de mercancía a las rutas: se solicitan, Tesorería y Cartera los autoriza viendo el estado de cuenta del vendedor,
// y la bodega los despacha. El cargue despachado es la remisión de traslado (soporte de la entrega) y queda toda la trazabilidad.
import { Router } from 'express';
import { db, tx, ahora, HttpError, moverStock, getConfig } from '../db.js';
import { wrap, n, num, entero, r2 } from '../util.js';
import { presentacionDe, aBase } from '../presentaciones.js';
import { auditar } from '../auditoria.js';
import { B, R, getRuta, exigir, can, puedeRuta } from '../scope.js';
import { servirDocumento, cantidad } from '../documentos.js';

const router = Router();
const DIAS_VENTANA = 30;

// ---------- Estado de cuenta de una ruta (lo que mira Tesorería antes de autorizar) ----------
export function estadoCuentaRuta(rutaId, cfg = getConfig()) {
  const hoy = ahora().slice(0, 10);
  const dias = Math.max(1, Math.min(365, Number(cfg.dias_cartera_vencida) || 8));
  const venc = db.prepare(`SELECT COUNT(DISTINCT cliente_id) AS clientes, COUNT(*) AS remisiones, COALESCE(SUM(total-pagado),0) AS valor, MIN(substr(fecha,1,10)) AS desde
    FROM remisiones WHERE ruta_id=? AND anulada=0 AND total-pagado>0.5 AND substr(fecha,1,10) <= date(?, ?)`).get(rutaId, hoy, `-${dias} days`);
  const cartera = db.prepare('SELECT COALESCE(SUM(total-pagado),0) AS v FROM remisiones WHERE ruta_id=? AND anulada=0 AND total-pagado>0.5').get(rutaId).v;
  const desde = db.prepare('SELECT date(?, ?) AS d').get(hoy, `-${DIAS_VENTANA} days`).d;
  const conMovimiento = db.prepare(`SELECT DISTINCT d FROM (
      SELECT substr(fecha,1,10) AS d FROM remisiones WHERE ruta_id=? AND anulada=0 AND substr(fecha,1,10)>=?
      UNION SELECT substr(fecha,1,10) FROM pagos WHERE ruta_id=? AND anulado=0 AND metodo='efectivo' AND substr(fecha,1,10)>=?
      UNION SELECT substr(fecha,1,10) FROM gastos WHERE ruta_id=? AND substr(fecha,1,10)>=?) WHERE d<? ORDER BY d`).all(rutaId, desde, rutaId, desde, rutaId, desde, hoy).map((x) => x.d);
  const cerrados = new Set(db.prepare('SELECT fecha FROM cierres WHERE ruta_id=? AND fecha>=?').all(rutaId, desde).map((x) => x.fecha));
  const sinCierre = conMovimiento.filter((d) => !cerrados.has(d));
  const faltantes = db.prepare('SELECT COALESCE(SUM(diferencia),0) AS v, COUNT(*) AS n FROM cierres WHERE ruta_id=? AND fecha>=? AND diferencia < -0.5').get(rutaId, desde);
  const vendedores = db.prepare('SELECT nombre FROM usuarios WHERE ruta_id=? AND activo=1 ORDER BY nombre').all(rutaId).map((x) => x.nombre);
  const motivos = [];
  if (venc.valor > 0.5) motivos.push(`Cartera vencida de ${venc.clientes} cliente(s) por $${Math.round(venc.valor).toLocaleString('es-CO')} (más de ${dias} días)`);
  if (sinCierre.length) motivos.push(`${sinCierre.length} día(s) sin cierre de caja: ${sinCierre.slice(-5).join(', ')}`);
  if (faltantes.n) motivos.push(`Faltantes en ${faltantes.n} cierre(s) por $${Math.round(-faltantes.v).toLocaleString('es-CO')}`);
  return {
    ruta_id: rutaId, vendedores, dias_vencida: dias, al_dia: motivos.length === 0, motivos,
    cartera_total: r2(cartera), cartera_vencida: r2(venc.valor), clientes_vencidos: venc.clientes, remisiones_vencidas: venc.remisiones, mas_antigua: venc.desde,
    dias_sin_cierre: sinCierre, faltante_cierres: r2(-faltantes.v),
  };
}

// Rutas que el usuario puede ver (Tesorería: todas; encargado de bodega: las de su bodega)
const rutasVisibles = (u) => db.prepare('SELECT r.*, b.nombre AS bodega FROM rutas r JOIN bodegas b ON b.id=r.bodega_id WHERE r.activa=1 ORDER BY b.nombre, r.nombre').all().filter((r) => puedeRuta(u, r.id));
const accede = (u) => can(u, 'inventario') || can(u, 'autorizar_cargue') || can(u, 'recibir_caja');

router.use((req, _res, next) => (accede(req.user) ? next() : next(new HttpError(403, 'No tienes permiso para esto'))));

router.get('/estado-cuenta', wrap((req, res) => {
  const cfg = getConfig();
  res.json(rutasVisibles(req.user).map((r) => ({ ruta: r.nombre, bodega: r.bodega, ...estadoCuentaRuta(r.id, cfg) })));
}));
router.get('/estado-cuenta/:rutaId', wrap((req, res) => {
  const r = getRuta(entero(req.params.rutaId));
  if (!r) throw new HttpError(404, 'Ruta no encontrada');
  exigir(puedeRuta(req.user, r.id), 'Esa ruta pertenece a otra bodega');
  res.json({ ruta: r.nombre, ...estadoCuentaRuta(r.id) });
}));

// ---------- Solicitudes ----------
const SEL = `SELECT c.*, ru.nombre AS ruta, b.nombre AS bodega, us.nombre AS solicita, ua.nombre AS autoriza, ud.nombre AS despacha,
  (SELECT COUNT(*) FROM cargue_items i WHERE i.cargue_id=c.id) AS productos
  FROM cargues c JOIN rutas ru ON ru.id=c.ruta_id JOIN bodegas b ON b.id=c.bodega_id
  LEFT JOIN usuarios us ON us.id=c.solicita_id LEFT JOIN usuarios ua ON ua.id=c.autoriza_id LEFT JOIN usuarios ud ON ud.id=c.despacha_id`;
const alcanceSql = (u) => (u.alcance === 'todo' ? '1=1' : u.alcance === 'bodega' ? `c.bodega_id=${Number(u.bodega_id)}` : `c.ruta_id=${Number(u.ruta_id) || 0}`);

function cargar(u, id) {
  const c = db.prepare(`${SEL} WHERE c.id=? AND ${alcanceSql(u)}`).get(id);
  if (!c) throw new HttpError(404, 'Cargue no encontrado');
  c.items = db.prepare('SELECT i.*, p.nombre, p.unidad FROM cargue_items i JOIN productos p ON p.id=i.producto_id WHERE i.cargue_id=? ORDER BY p.nombre').all(id);
  c.estado_cuenta = c.estado_cuenta ? JSON.parse(c.estado_cuenta) : null;
  return c;
}

router.get('/', wrap((req, res) => {
  const estado = ['pendiente', 'autorizado', 'rechazado', 'despachado', 'anulado'].includes(req.query.estado) ? `AND c.estado='${req.query.estado}'` : '';
  res.json(db.prepare(`${SEL} WHERE ${alcanceSql(req.user)} ${estado} ORDER BY c.id DESC LIMIT 200`).all());
}));

router.get('/:id', wrap((req, res) => {
  const c = cargar(req.user, entero(req.params.id));
  res.json({ ...c, estado_cuenta_actual: c.estado === 'pendiente' ? estadoCuentaRuta(c.ruta_id) : null });
}));

// Registra el cargue con sus renglones (cantidades en unidades base, con la presentación que se pidió para mostrarla). Va dentro de una transacción del llamador.
export function insertarCargue({ ruta, items, usuarioId, nota, estado = 'pendiente' }) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Agrega al menos un producto');
  const id = Number(db.prepare('INSERT INTO cargues (fecha,ruta_id,bodega_id,estado,solicita_id,nota) VALUES (?,?,?,?,?,?)').run(ahora(), ruta.id, ruta.bodega_id, estado, usuarioId, n(nota)).lastInsertRowid);
  const ins = db.prepare('INSERT INTO cargue_items (cargue_id,producto_id,cantidad,presentacion_id,cantidad_pres,presentacion) VALUES (?,?,?,?,?,?)');
  let hay = 0;
  for (const i of items) {
    const pres = presentacionDe(Number(i.producto_id), i.presentacion_id);
    const cant = num(i.cantidad, 'Cantidad');
    const q = aBase(cant, pres);
    if (q <= 0) continue;
    ins.run(id, Number(i.producto_id), q, pres.id ?? null, pres.id ? cant : null, pres.nombre ?? null); hay += 1;
  }
  if (!hay) throw new HttpError(400, 'Agrega al menos un producto con cantidad');
  return id;
}

// Mueve la mercancía de la bodega a la ruta y deja el cargue como despachado
export function despacharCargue(id, usuarioId) {
  const c = db.prepare('SELECT * FROM cargues WHERE id=?').get(id);
  const items = db.prepare('SELECT * FROM cargue_items WHERE cargue_id=?').all(id);
  const ref = `CG-${String(id).padStart(6, '0')}`;
  for (const i of items) {
    moverStock({ productoId: i.producto_id, ubicacion: B(c.bodega_id), delta: -i.cantidad, tipo: 'cargue', referencia: ref, usuarioId });
    moverStock({ productoId: i.producto_id, ubicacion: R(c.ruta_id), delta: i.cantidad, tipo: 'cargue', referencia: ref, usuarioId });
  }
  db.prepare("UPDATE cargues SET estado='despachado', despacha_id=?, fecha_despacho=? WHERE id=?").run(usuarioId, ahora(), id);
}

router.post('/', wrap((req, res) => {
  exigir(can(req.user, 'inventario'), 'No tienes permiso para solicitar cargues');
  const ruta = getRuta(Number(req.body.ruta_id));
  if (!ruta) throw new HttpError(400, 'Elige la ruta');
  exigir(puedeRuta(req.user, ruta.id), 'Esa ruta pertenece a otra bodega');
  const id = tx(() => insertarCargue({ ruta, items: req.body.items, usuarioId: req.user.id, nota: req.body.nota }));
  auditar(req.user, 'solicitar cargue', 'cargue', id, ruta.nombre);
  res.json({ id });
}));

const pendiente = (c, ...estados) => { if (!estados.includes(c.estado)) throw new HttpError(409, `El cargue está ${c.estado}`); };

router.post('/:id/autorizar', wrap((req, res) => {
  exigir(can(req.user, 'autorizar_cargue'), 'No tienes permiso para autorizar cargues');
  const c = cargar(req.user, entero(req.params.id));
  pendiente(c, 'pendiente');
  exigir(c.solicita_id !== req.user.id || req.user.alcance === 'todo' && req.user.rol === 'admin', 'No puedes autorizar un cargue que tú mismo solicitaste');
  const estado = estadoCuentaRuta(c.ruta_id);
  const nota = n(req.body.nota);
  if (!estado.al_dia && !nota) throw new HttpError(400, 'El vendedor no está al día. Escribe el motivo por el que autorizas de todas formas');
  db.prepare("UPDATE cargues SET estado='autorizado', autoriza_id=?, fecha_autoriza=?, nota_autoriza=?, estado_cuenta=? WHERE id=?")
    .run(req.user.id, ahora(), nota, JSON.stringify(estado), c.id);
  auditar(req.user, estado.al_dia ? 'autorizar cargue' : 'autorizar cargue con excepción', 'cargue', c.id, `${c.ruta}${nota ? ' · ' + nota : ''}`);
  res.json({ ok: true });
}));

router.post('/:id/rechazar', wrap((req, res) => {
  exigir(can(req.user, 'autorizar_cargue'), 'No tienes permiso para rechazar cargues');
  const c = cargar(req.user, entero(req.params.id));
  pendiente(c, 'pendiente');
  const motivo = n(req.body.motivo);
  if (!motivo) throw new HttpError(400, 'Escribe el motivo del rechazo');
  db.prepare("UPDATE cargues SET estado='rechazado', autoriza_id=?, fecha_autoriza=?, nota_autoriza=?, estado_cuenta=? WHERE id=?")
    .run(req.user.id, ahora(), motivo, JSON.stringify(estadoCuentaRuta(c.ruta_id)), c.id);
  auditar(req.user, 'rechazar cargue', 'cargue', c.id, `${c.ruta} · ${motivo}`);
  res.json({ ok: true });
}));

router.post('/:id/despachar', wrap((req, res) => {
  exigir(can(req.user, 'inventario'), 'No tienes permiso para despachar cargues');
  const c = cargar(req.user, entero(req.params.id));
  pendiente(c, 'autorizado');
  tx(() => despacharCargue(c.id, req.user.id));
  auditar(req.user, 'despachar cargue', 'cargue', c.id, c.ruta);
  res.json({ ok: true });
}));

router.post('/:id/anular', wrap((req, res) => {
  const c = cargar(req.user, entero(req.params.id));
  pendiente(c, 'pendiente', 'autorizado');
  exigir(c.solicita_id === req.user.id || can(req.user, 'autorizar_cargue') || req.user.alcance === 'todo', 'Solo quien lo solicitó o Tesorería puede anularlo');
  db.prepare("UPDATE cargues SET estado='anulado' WHERE id=?").run(c.id);
  auditar(req.user, 'anular cargue', 'cargue', c.id, c.ruta);
  res.json({ ok: true });
}));

// ---------- Remisión de traslado (soporte de la entrega al vendedor) ----------
export function specCargue(c) {
  const num = `CG-${String(c.id).padStart(6, '0')}`;
  const texto = (i) => (i.presentacion ? `${cantidad(i.cantidad_pres)} ${i.presentacion} (${cantidad(i.cantidad)} und)` : `${cantidad(i.cantidad)} ${i.unidad || 'und'}`);
  const estadoTxt = { pendiente: 'PENDIENTE DE AUTORIZACIÓN · NO ENTREGAR', autorizado: 'AUTORIZADO · PENDIENTE DE DESPACHO', rechazado: 'RECHAZADO', despachado: 'DESPACHADO', anulado: 'ANULADO' }[c.estado];
  const ec = c.estado_cuenta;
  return {
    titulo: 'REMISIÓN DE TRASLADO', numero: num, fecha: c.fecha_despacho || c.fecha,
    estado: { texto: estadoTxt, rojo: c.estado !== 'despachado' },
    datos: [['Origen', `Bodega ${c.bodega}`], ['Destino', `Ruta ${c.ruta}`], ['Solicitó', c.solicita], ['Autorizó', c.autoriza ? `${c.autoriza} (${(c.fecha_autoriza || '').slice(0, 16)})` : 'Sin autorización registrada'], ['Despachó', c.despacha || '—']],
    tabla: { cols: [{ t: 'Producto', w: 5 }, { t: 'Cantidad', w: 3, a: 'r' }], filas: c.items.map((i) => [i.nombre, texto(i)]) },
    totales: [['Total unidades', cantidad(c.items.reduce((a, i) => a + i.cantidad, 0))]],
    notas: [
      ...(c.nota ? [`Nota: ${c.nota}`] : []),
      ...(ec ? [`Estado de cuenta al autorizar: ${ec.al_dia ? 'al día' : 'NO al día — ' + ec.motivos.join('; ')}${c.nota_autoriza ? ` · Observación de Tesorería: ${c.nota_autoriza}` : ''}`] : []),
    ],
    firmas: ['Entrega (bodega)', 'Recibe (vendedor)'],
  };
}
router.get('/:id/documento', wrap((req, res) => {
  const c = cargar(req.user, entero(req.params.id));
  servirDocumento(req, res, specCargue(c), getConfig(), `traslado-CG-${c.id}`);
}));

export default router;
