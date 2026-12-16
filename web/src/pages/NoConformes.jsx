import { useState } from 'react';
import { get, post, qty, useCarga, useUbicaciones, can } from '../lib.js';
import { Header, Cargando, Vacio, Modal, Campo, toast, useAccion, SelectorPunto } from '../ui.jsx';
import { BotonFoto, FotosPendientes, Imagen } from '../soportes.jsx';
import { BotonesDocumento } from '../documentos.jsx';

const num = (id) => `NC-${String(id).padStart(6, '0')}`;

// Producto no conforme: se reporta lo que no se puede vender y el encargado decide qué se hace con él
export function NoConformes({ user }) {
  const [estado, setEstado] = useState('abierto');
  const s = useCarga(() => get(`/no-conformes${estado ? `?estado=${estado}` : ''}`), [estado]);
  const cat = useCarga(() => get('/no-conformes/catalogos'), []);
  const [nuevo, setNuevo] = useState(false);
  const [ver, setVer] = useState(null);
  return (
    <>
      <Header titulo="Producto no conforme" atras="/mas" />
      <main>
        {can(user, 'no_conformes') && <button className="btn block" style={{ marginBottom: 10 }} onClick={() => setNuevo(true)}>+ Reportar producto no conforme</button>}
        <div className="pestanas">{[['abierto', 'Abiertos'], ['cerrado', 'Cerrados'], ['', 'Todos']].map(([k, t]) => <button key={t} className={estado === k ? 'on' : ''} onClick={() => setEstado(k)}>{t}</button>)}</div>
        {s.loading || s.error ? <Cargando s={s} /> : s.data.length === 0 ? <Vacio>No hay registros</Vacio> : (
          <div className="card list">{s.data.map((x) => (
            <div key={x.id} className="item" onClick={() => setVer(x.id)}>
              <div className="grow"><div className="bold">{num(x.id)} · {x.producto}</div><div className="mut">{x.fecha.slice(0, 16)} · {x.causa_texto} · {qty(x.cantidad)} {x.unidad || 'und'} · {x.registra}</div></div>
              <span className={'tag ' + (x.estado === 'abierto' ? 'warn' : 'ok')}>{x.estado === 'abierto' ? 'Abierto' : 'Cerrado'}</span>
            </div>))}</div>
        )}
      </main>
      {nuevo && cat.data && <Nuevo user={user} cat={cat.data} onClose={() => setNuevo(false)} onHecho={() => { setNuevo(false); s.recargar(); }} />}
      {ver && cat.data && <Detalle id={ver} user={user} cat={cat.data} onClose={() => setVer(null)} onHecho={() => { setVer(null); s.recargar(); }} />}
    </>
  );
}

function Nuevo({ user, cat, onClose, onHecho }) {
  const { bodegas } = useUbicaciones();
  const productos = useCarga(() => get('/productos'), []);
  const proveedores = useCarga(() => (user.alcance === 'ruta' ? [] : get('/proveedores')), []);
  const esRuta = user.alcance === 'ruta';
  const [origen, setOrigen] = useState(esRuta ? 'ruta' : 'bodega');
  const [ub, setUb] = useState(user.alcance === 'bodega' ? `B${user.bodega_id}` : '');
  const [f, setF] = useState({ producto_id: '', cantidad: '', causa: 'danado', descripcion: '', proveedor_id: '', factura: '' });
  const [q, setQ] = useState('');
  const [fotos, setFotos] = useState([]);
  const [ocupado, run] = useAccion();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const lista = (productos.data || []).filter((p) => p.activo !== 0 && p.nombre.toLowerCase().includes(q.toLowerCase())).slice(0, 30);
  return (
    <Modal titulo="Reportar producto no conforme" onClose={onClose}>
      {!esRuta && (
        <label className="f">¿Dónde se detectó?
          <select value={origen} onChange={(e) => { setOrigen(e.target.value); setUb(''); }}>
            <option value="bodega">En una bodega</option><option value="ruta">En un carro (ruta)</option><option value="proveedor">Al recibir de un proveedor</option>
          </select>
        </label>
      )}
      {!esRuta && origen !== 'proveedor' && <SelectorPunto bodegas={bodegas} value={ub} onChange={setUb} label={origen === 'bodega' ? 'Bodega' : 'Ruta'} mostrador={origen === 'bodega'} />}
      {origen === 'proveedor' && (
        <>
          <label className="f">Proveedor<select value={f.proveedor_id} onChange={set('proveedor_id')}><option value="">— elegir —</option>{(proveedores.data || []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}</select></label>
          <Campo label="Factura (opcional)" value={f.factura} onChange={set('factura')} />
        </>
      )}
      <input className="q" placeholder="Buscar producto…" value={q} onChange={(e) => setQ(e.target.value)} />
      <label className="f">Producto
        <select value={f.producto_id} onChange={set('producto_id')}><option value="">— elegir —</option>{lista.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}</select>
      </label>
      <Campo label="Cantidad (unidades)" inputMode="decimal" value={f.cantidad} onChange={set('cantidad')} />
      <label className="f">Causa<select value={f.causa} onChange={set('causa')}>{Object.entries(cat.causas).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
      <label className="f">Descripción (qué pasó)<textarea rows={2} value={f.descripcion} onChange={set('descripcion')} /></label>
      <FotosPendientes fotos={fotos} onQuitar={(i) => setFotos(fotos.filter((_, k) => k !== i))} />
      {fotos.length < 3 && <BotonFoto texto="📷 Foto del producto" onFoto={(img) => setFotos([...fotos, img])} />}
      <button className="btn block" style={{ marginTop: 10 }} disabled={ocupado || !f.producto_id || !f.cantidad || (origen !== 'proveedor' && !esRuta && !ub)}
        onClick={() => run(async () => { await post('/no-conformes', { origen, ubicacion: ub || undefined, producto_id: Number(f.producto_id), cantidad: Number(f.cantidad), causa: f.causa, descripcion: f.descripcion, proveedor_id: f.proveedor_id ? Number(f.proveedor_id) : undefined, factura: f.factura, fotos: fotos.length ? fotos : undefined }); onHecho(); },
          origen === 'proveedor' ? 'Registrado' : 'Registrado y descontado del inventario')}>Registrar</button>
    </Modal>
  );
}

function Detalle({ id, user, cat, onClose, onHecho }) {
  const s = useCarga(() => get(`/no-conformes/${id}`), [id]);
  const [disp, setDisp] = useState('destruccion');
  const [nota, setNota] = useState('');
  const [ocupado, run] = useAccion();
  const x = s.data;
  return (
    <Modal titulo={x ? `${num(x.id)} · ${x.producto}` : 'Registro'} onClose={onClose}>
      {s.loading || s.error ? <Cargando s={s} /> : (
        <>
          <div className="mut">{x.fecha.slice(0, 16)} · {x.origen === 'proveedor' ? `Proveedor${x.proveedor ? ` ${x.proveedor}` : ''}${x.factura ? ` · factura ${x.factura}` : ''}` : x.lugar} · registró {x.registra}</div>
          <div style={{ margin: '8px 0' }}><b>{qty(x.cantidad)} {x.unidad || 'und'}</b> · {x.causa_texto}</div>
          {x.descripcion && <div>{x.descripcion}</div>}
          {x.fotos.length > 0 && <div className="fotos" style={{ margin: '8px 0' }}>{x.fotos.map((f) => <Imagen key={f.id} url={`/no-conformes/${x.id}/foto/${f.id}`} alt="Producto" />)}</div>}
          {x.estado === 'cerrado' ? (
            <div className="card" style={{ borderLeft: '4px solid #15803d' }}><div className="bold ok">Cerrado: {x.disposicion_texto}</div><div className="mut">{x.dispone} · {(x.fecha_disposicion || '').slice(0, 16)}</div>{x.nota_disposicion && <div>{x.nota_disposicion}</div>}</div>
          ) : can(user, 'inventario') ? (
            <div className="card">
              <div className="bold">¿Qué se hizo con el producto?</div>
              <label className="f"><select value={disp} onChange={(e) => setDisp(e.target.value)}>{Object.entries(cat.disposiciones).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
              <Campo label={disp === 'otra' ? 'Explica qué se hizo (obligatorio)' : 'Observación (opcional)'} value={nota} onChange={(e) => setNota(e.target.value)} />
              <button className="btn block" disabled={ocupado} onClick={() => run(async () => { await post(`/no-conformes/${id}/disponer`, { disposicion: disp, nota }); onHecho(); }, 'Registro cerrado')}>Cerrar con esta decisión</button>
            </div>
          ) : <div className="mut">Pendiente de que el encargado decida qué se hace con el producto.</div>}
          <BotonesDocumento url={`/no-conformes/${x.id}/documento`} clase="" />
        </>
      )}
    </Modal>
  );
}
