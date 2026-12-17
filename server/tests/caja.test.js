import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { iniciar } from './ayuda.js';

const { server, call, login } = await iniciar();
after(() => server.close());
const base = () => `http://localhost:${server.address().port}/api`;
const doc = (url, token) => fetch(base() + url, { headers: { Authorization: `Bearer ${token}` } });
const foto = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');

const ctx = {};
test('preparar: ruta con vendedor que vendió y cerró caja, tesorería y encargado', async () => {
  const admin = ctx.admin = await login('admin', 'admin123');
  ctx.b = (await call('GET', '/bodegas', null, admin)).body[0].id;
  ctx.ruta = (await call('POST', '/rutas', { nombre: 'Carro 1', bodega_id: ctx.b }, admin)).body.id;
  ctx.ruta2 = (await call('POST', '/rutas', { nombre: 'Carro 2', bodega_id: ctx.b }, admin)).body.id;
  await call('POST', '/usuarios', { nombre: 'Nico', usuario: 'nico', clave: 'secreto1', rol: 'vendedor', ruta_id: ctx.ruta }, admin);
  await call('POST', '/usuarios', { nombre: 'Vera', usuario: 'vera', clave: 'secreto1', rol: 'vendedor', ruta_id: ctx.ruta2 }, admin);
  await call('POST', '/usuarios', { nombre: 'Ana', usuario: 'ana', clave: 'secreto1', rol: 'bodeguero', bodega_id: ctx.b }, admin);
  await call('POST', '/usuarios', { nombre: 'Tere', usuario: 'tere', clave: 'secreto1', rol: 'tesoreria' }, admin);
  await call('POST', '/usuarios', { nombre: 'Lola', usuario: 'lola', clave: 'secreto1', rol: 'tesoreria' }, admin);
  for (const u of ['nico', 'vera', 'ana', 'tere', 'lola']) ctx[u] = await login(u, 'secreto1');
  ctx.prod = (await call('POST', '/productos', { nombre: 'Pan', precio: 1000, costo: 600 }, admin)).body.id;
  await call('POST', '/compras', { bodega_id: ctx.b, items: [{ producto_id: ctx.prod, cantidad: 200, costo: 600 }] }, admin);
  await call('POST', '/inventario/cargue', { ruta_id: ctx.ruta, sentido: 'cargue', items: [{ producto_id: ctx.prod, cantidad: 100 }] }, ctx.ana);
  ctx.cli = (await call('POST', '/clientes', { nombre: 'Tienda' }, ctx.nico)).body.id;
  assert.equal((await call('POST', '/remisiones', { cliente_id: ctx.cli, tipo_pago: 'contado', items: [{ producto_id: ctx.prod, cantidad: 10 }] }, ctx.nico)).status, 200);
  assert.equal((await call('POST', '/cierre', { entregado: 10000 }, ctx.nico)).status, 200);
});

test('solo Tesorería ve los cierres por recibir y recibe el efectivo con su recibo de caja', async () => {
  assert.equal((await call('GET', '/caja/pendientes', null, ctx.nico)).status, 403);
  assert.equal((await call('GET', '/caja/pendientes', null, ctx.ana)).status, 403);
  const pend = (await call('GET', '/caja/pendientes', null, ctx.tere)).body;
  assert.equal(pend.length, 1);
  assert.equal(pend[0].entregado, 10000);
  const r = await call('POST', '/caja/recibos', { cierre_id: pend[0].id }, ctx.tere);
  assert.equal(r.status, 200);
  assert.equal((await call('POST', '/caja/recibos', { cierre_id: pend[0].id }, ctx.tere)).status, 409); // un recibo por cierre
  assert.equal((await call('GET', '/caja/pendientes', null, ctx.tere)).body.length, 0);
  const lista = (await call('GET', '/caja/recibos', null, ctx.tere)).body;
  assert.equal(lista[0].valor, 10000);
  assert.equal((await call('GET', '/caja/recibos', null, ctx.lola)).body.length, 0); // cada auxiliar ve los suyos
  const pdf = await doc(`/caja/recibos/${r.body.id}/documento?formato=carta`, ctx.tere);
  assert.match(pdf.headers.get('content-type'), /pdf/);
  const t = (await (await doc(`/caja/recibos/${r.body.id}/documento?formato=tirilla`, ctx.tere)).json());
  assert.ok(t.renglones.some((x) => /RECIBO DE CAJA/.test(x.t)));
  assert.equal((await doc(`/caja/recibos/${r.body.id}/documento`, ctx.lola)).status, 404);
  ctx.recibo = r.body.id;
});

test('cierre de caja del auxiliar: suma sus recibos, exige explicar diferencias y los deja cerrados', async () => {
  const r2 = (await call('POST', '/caja/recibos', { ruta_id: ctx.ruta, valor: 5000, nota: 'Abono adicional' }, ctx.tere)).body.id;
  const act = (await call('GET', '/caja/cierre-actual', null, ctx.tere)).body;
  assert.equal(act.total, 15000);
  assert.equal(act.cantidad, 2);
  assert.equal((await call('POST', '/caja/cierre', { contado: 14000 }, ctx.tere)).status, 400); // diferencia sin explicar
  const c = await call('POST', '/caja/cierre', { contado: 14000, nota: 'Faltó un billete' }, ctx.tere);
  assert.equal(c.status, 200);
  assert.equal(c.body.diferencia, -1000);
  assert.equal((await call('GET', '/caja/cierre-actual', null, ctx.tere)).body.cantidad, 0);
  assert.equal((await call('POST', '/caja/cierre', { contado: 0 }, ctx.tere)).status, 400); // nada pendiente
  assert.equal((await call('POST', `/caja/recibos/${ctx.recibo}/anular`, { motivo: 'x' }, ctx.tere)).status, 409); // ya cerrado
  assert.ok(r2);
  const pdf = await doc(`/caja/cierres/${c.body.id}/documento?formato=carta`, ctx.tere);
  assert.match(pdf.headers.get('content-type'), /pdf/);
  assert.equal((await call('GET', '/caja/cierres', null, ctx.lola)).body.length, 0);
});

test('anular un recibo exige motivo y deja de contar', async () => {
  const id = (await call('POST', '/caja/recibos', { ruta_id: ctx.ruta, valor: 3000 }, ctx.tere)).body.id;
  assert.equal((await call('POST', `/caja/recibos/${id}/anular`, {}, ctx.tere)).status, 400);
  assert.equal((await call('POST', `/caja/recibos/${id}/anular`, { motivo: 'Error de digitación' }, ctx.tere)).status, 200);
  assert.equal((await call('GET', '/caja/cierre-actual', null, ctx.tere)).body.cantidad, 0);
});

test('recibo de abono de un cliente: lo imprime quien cobró y no otra ruta', async () => {
  await call('POST', '/remisiones', { cliente_id: ctx.cli, tipo_pago: 'credito', items: [{ producto_id: ctx.prod, cantidad: 5 }] }, ctx.nico);
  assert.equal((await call('POST', '/pagos', { cliente_id: ctx.cli, valor: 2000 }, ctx.nico)).status, 200);
  const { db } = await import('../db.js');
  const pago = db.prepare('SELECT id FROM pagos WHERE valor=2000').get().id;
  assert.equal((await doc(`/caja/abonos/${pago}/documento?formato=carta`, ctx.nico)).status, 200);
  assert.equal((await doc(`/caja/abonos/${pago}/documento?formato=carta`, ctx.tere)).status, 200);
  assert.equal((await doc(`/caja/abonos/${pago}/documento?formato=carta`, ctx.vera)).status, 404);
});

test('producto no conforme: el vendedor reporta lo de su carro y se descuenta; el encargado decide', async () => {
  const stock = async (ub) => (await call('GET', `/inventario?ub=${ub}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod)?.cantidad;
  const antes = await stock(`R${ctx.ruta}`);
  const r = await call('POST', '/no-conformes', { origen: 'ruta', producto_id: ctx.prod, cantidad: 4, causa: 'danado', descripcion: 'Se aplastó en el carro', fotos: [foto] }, ctx.nico);
  assert.equal(r.status, 200);
  assert.equal(antes - await stock(`R${ctx.ruta}`), 4);
  const det = (await call('GET', `/no-conformes/${r.body.id}`, null, ctx.nico)).body;
  assert.equal(det.estado, 'abierto');
  assert.equal(det.fotos.length, 1);
  assert.equal((await doc(`/no-conformes/${r.body.id}/foto/${det.fotos[0].id}`, ctx.ana)).status, 200);
  // otra ruta no ve el registro ni puede reportar en el carro ajeno
  assert.equal((await call('GET', `/no-conformes/${r.body.id}`, null, ctx.vera)).status, 404);
  assert.equal((await call('POST', '/no-conformes', { origen: 'bodega', ubicacion: `B${ctx.b}`, producto_id: ctx.prod, cantidad: 1, causa: 'vencido' }, ctx.nico)).status, 403);
  // el vendedor no decide la disposición; el encargado sí, una sola vez
  assert.equal((await call('POST', `/no-conformes/${r.body.id}/disponer`, { disposicion: 'destruccion' }, ctx.nico)).status, 403);
  assert.equal((await call('POST', `/no-conformes/${r.body.id}/disponer`, {}, ctx.ana)).status, 400);
  assert.equal((await call('POST', `/no-conformes/${r.body.id}/disponer`, { disposicion: 'destruccion', nota: 'Acta firmada' }, ctx.ana)).status, 200);
  assert.equal((await call('POST', `/no-conformes/${r.body.id}/disponer`, { disposicion: 'destruccion' }, ctx.ana)).status, 409);
  assert.equal((await call('GET', `/no-conformes/${r.body.id}`, null, ctx.ana)).body.estado, 'cerrado');
  const pdf = await doc(`/no-conformes/${r.body.id}/documento?formato=carta`, ctx.ana);
  assert.match(pdf.headers.get('content-type'), /pdf/);
});

test('producto no conforme en bodega y de proveedor; sin inventario suficiente no se registra', async () => {
  const antes = (await call('GET', `/inventario?ub=B${ctx.b}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod).cantidad;
  assert.equal((await call('POST', '/no-conformes', { origen: 'bodega', ubicacion: `B${ctx.b}`, producto_id: ctx.prod, cantidad: 3, causa: 'vencido' }, ctx.ana)).status, 200);
  assert.equal((await call('GET', `/inventario?ub=B${ctx.b}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod).cantidad, antes - 3);
  assert.equal((await call('POST', '/no-conformes', { origen: 'bodega', ubicacion: `B${ctx.b}`, producto_id: ctx.prod, cantidad: 99999, causa: 'vencido' }, ctx.ana)).status, 409);
  // de proveedor: no toca inventario
  assert.equal((await call('POST', '/no-conformes', { origen: 'proveedor', ubicacion: `B${ctx.b}`, producto_id: ctx.prod, cantidad: 10, causa: 'empaque', factura: 'F-77' }, ctx.ana)).status, 200);
  assert.equal((await call('GET', `/inventario?ub=B${ctx.b}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod).cantidad, antes - 3);
  assert.equal((await call('POST', '/no-conformes', { origen: 'bodega', ubicacion: `B${ctx.b}`, producto_id: ctx.prod, cantidad: 1, causa: 'inventado' }, ctx.ana)).status, 400);
  const lista = (await call('GET', '/no-conformes?estado=abierto', null, ctx.ana)).body;
  assert.equal(lista.length, 2);
});
