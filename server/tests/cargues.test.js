import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { iniciar } from './ayuda.js';

const { server, call, login } = await iniciar();
after(() => server.close());

const ctx = {};
test('preparar: bodega con inventario, ruta, vendedor, encargado y auxiliar de tesorería', async () => {
  const admin = ctx.admin = await login('admin', 'admin123');
  ctx.b = (await call('GET', '/bodegas', null, admin)).body[0].id;
  ctx.ruta = (await call('POST', '/rutas', { nombre: 'Carro 1', bodega_id: ctx.b }, admin)).body.id;
  await call('POST', '/usuarios', { nombre: 'Nico', usuario: 'nico', clave: 'secreto1', rol: 'vendedor', ruta_id: ctx.ruta }, admin);
  await call('POST', '/usuarios', { nombre: 'Ana', usuario: 'ana', clave: 'secreto1', rol: 'bodeguero', bodega_id: ctx.b }, admin);
  await call('POST', '/usuarios', { nombre: 'Tere', usuario: 'tere', clave: 'secreto1', rol: 'tesoreria' }, admin);
  ctx.nico = await login('nico', 'secreto1'); ctx.ana = await login('ana', 'secreto1'); ctx.tere = await login('tere', 'secreto1');
  ctx.prod = (await call('POST', '/productos', { nombre: 'Pan', precio: 1000, costo: 600 }, admin)).body.id;
  await call('POST', '/compras', { bodega_id: ctx.b, items: [{ producto_id: ctx.prod, cantidad: 200, costo: 600 }] }, admin);
  ctx.cli = (await call('POST', '/clientes', { nombre: 'Tienda La Paz' }, ctx.nico)).body.id;
});

test('un cargue directo deja su remisión de traslado como soporte', async () => {
  const r = await call('POST', '/inventario/cargue', { ruta_id: ctx.ruta, sentido: 'cargue', items: [{ producto_id: ctx.prod, cantidad: 50 }] }, ctx.ana);
  assert.equal(r.status, 200);
  assert.ok(r.body.cargue_id);
  const c = (await call('GET', `/cargues/${r.body.cargue_id}`, null, ctx.ana)).body;
  assert.equal(c.estado, 'despachado');
  assert.equal(c.items[0].cantidad, 50);
  const pdf = await fetch(`http://localhost:${server.address().port}/api/cargues/${c.id}/documento?formato=carta`, { headers: { Authorization: `Bearer ${ctx.ana}` } });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type'), /pdf/);
  const t = (await call('GET', `/cargues/${c.id}/documento?formato=tirilla&papel=58`, null, ctx.ana)).body;
  assert.equal(t.ancho, 32);
  assert.ok(t.renglones.some((x) => /TRASLADO/.test(x.t)));
});

test('el vendedor no ve cargues ni estados de cuenta', async () => {
  assert.equal((await call('GET', '/cargues', null, ctx.nico)).status, 403);
  assert.equal((await call('GET', '/cargues/estado-cuenta', null, ctx.nico)).status, 403);
});

test('estado de cuenta: cartera vencida y días sin cierre impiden estar al día', async () => {
  let e = (await call('GET', `/cargues/estado-cuenta/${ctx.ruta}`, null, ctx.tere)).body;
  assert.equal(e.al_dia, true);
  await call('POST', '/remisiones', { cliente_id: ctx.cli, tipo_pago: 'credito', items: [{ producto_id: ctx.prod, cantidad: 10 }] }, ctx.nico);
  const { db } = await import('../db.js');
  db.prepare("UPDATE remisiones SET fecha='2020-01-01 10:00:00' WHERE ruta_id=?").run(ctx.ruta); // venta antigua sin pagar
  e = (await call('GET', `/cargues/estado-cuenta/${ctx.ruta}`, null, ctx.tere)).body;
  assert.equal(e.al_dia, false);
  assert.equal(e.cartera_vencida, 10000);
  assert.equal(e.clientes_vencidos, 1);
  assert.ok(e.motivos.some((m) => /vencida/.test(m)));
});

test('con la autorización exigida: solicitud, autorización con excepción y despacho', async () => {
  assert.equal((await call('PUT', '/config', { exigir_autorizacion_cargue: '1' }, ctx.admin)).status, 200);
  // el cargue directo se bloquea
  assert.equal((await call('POST', '/inventario/cargue', { ruta_id: ctx.ruta, sentido: 'cargue', items: [{ producto_id: ctx.prod, cantidad: 5 }] }, ctx.ana)).status, 409);
  const sol = await call('POST', '/cargues', { ruta_id: ctx.ruta, items: [{ producto_id: ctx.prod, cantidad: 20 }], nota: 'Cargue lunes' }, ctx.ana);
  assert.equal(sol.status, 200);
  const id = sol.body.id;
  // sin autorizar no se despacha
  assert.equal((await call('POST', `/cargues/${id}/despachar`, null, ctx.ana)).status, 409);
  // solo Tesorería autoriza
  assert.equal((await call('POST', `/cargues/${id}/autorizar`, {}, ctx.ana)).status, 403);
  // el vendedor tiene cartera vencida: hay que escribir el motivo
  assert.equal((await call('POST', `/cargues/${id}/autorizar`, {}, ctx.tere)).status, 400);
  assert.equal((await call('POST', `/cargues/${id}/autorizar`, { nota: 'Gerencia lo aprobó' }, ctx.tere)).status, 200);
  const c = (await call('GET', `/cargues/${id}`, null, ctx.tere)).body;
  assert.equal(c.estado, 'autorizado');
  assert.equal(c.autoriza, 'Tere');
  assert.equal(c.estado_cuenta.al_dia, false); // queda la foto del estado de cuenta al autorizar
  const antes = (await call('GET', `/inventario?ub=R${ctx.ruta}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod).cantidad;
  assert.equal((await call('POST', `/cargues/${id}/despachar`, null, ctx.ana)).status, 200);
  const despues = (await call('GET', `/inventario?ub=R${ctx.ruta}`, null, ctx.ana)).body.productos.find((p) => p.id === ctx.prod).cantidad;
  assert.equal(despues - antes, 20);
  assert.equal((await call('POST', `/cargues/${id}/despachar`, null, ctx.ana)).status, 409); // no se despacha dos veces
  assert.equal((await call('GET', `/cargues/${id}`, null, ctx.ana)).body.estado, 'despachado');
});

test('rechazar exige motivo y el que solicita no autoriza el suyo', async () => {
  const id = (await call('POST', '/cargues', { ruta_id: ctx.ruta, items: [{ producto_id: ctx.prod, cantidad: 5 }] }, ctx.ana)).body.id;
  assert.equal((await call('POST', `/cargues/${id}/rechazar`, {}, ctx.tere)).status, 400);
  assert.equal((await call('POST', `/cargues/${id}/rechazar`, { motivo: 'Debe cartera' }, ctx.tere)).status, 200);
  assert.equal((await call('POST', `/cargues/${id}/despachar`, null, ctx.ana)).status, 409);
  // un usuario con ambos permisos no se autoriza a sí mismo
  const { db } = await import('../db.js');
  db.prepare("UPDATE roles SET permisos=? WHERE clave='tesoreria'").run(JSON.stringify(['autorizar_cargue', 'inventario']));
  const t2 = await login('tere', 'secreto1');
  const id2 = (await call('POST', '/cargues', { ruta_id: ctx.ruta, items: [{ producto_id: ctx.prod, cantidad: 5 }] }, t2)).body.id;
  assert.equal((await call('POST', `/cargues/${id2}/autorizar`, { nota: 'x' }, t2)).status, 403);
});
