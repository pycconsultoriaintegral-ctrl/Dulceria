import { useState } from 'react';
import { get, post, money, qty, useCarga, can, abrirDocumentoPdf, ir } from '../lib.js';
import { imprimirDocumento } from '../impresora.js';
import { Header, Cargando, Vacio, Modal, toast, useAccion } from '../ui.jsx';

const ETIQUETA = { pendiente: ['Por autorizar', 'warn'], autorizado: ['Autorizado', ''], rechazado: ['Rechazado', 'mal'], despachado: ['Despachado', 'ok'], anulado: ['Anulado', 'mut'] };
const num = (id) => `CG-${String(id).padStart(6, '0')}`;
const cuando = (f) => String(f || '').slice(0, 16);

// Estado de cuenta de una ruta: lo que Tesorería revisa antes de autorizar un cargue
export function EstadoCuenta({ e }) {
  if (!e) return null;
  return (
    <div className="card" style={{ borderLeft: `4px solid ${e.al_dia ? '#15803d' : '#b91c1c'}`, margin: '8px 0' }}>
      <div className={'bold ' + (e.al_dia ? 'ok' : 'mal')}>{e.al_dia ? '✅ Al día' : '⚠ No está al día'}{e.vendedores?.length ? ` · ${e.vendedores.join(', ')}` : ''}</div>
      {e.motivos?.map((m) => <div key={m} style={{ marginTop: 4 }}>• {m}</div>)}
      <div className="mut" style={{ marginTop: 6 }}>
        Cartera total {money(e.cartera_total)} · vencida {money(e.cartera_vencida)}{e.mas_antigua ? ` (desde ${e.mas_antigua})` : ''}
      </div>
    </div>
  );
}

export function Cargues({ user, cfg }) {
  const autoriza = can(user, 'autorizar_cargue');
  const [tab, setTab] = useState(autoriza ? 'pendiente' : '');
  const lista = useCarga(() => get(`/cargues${tab && tab !== 'cuenta' ? `?estado=${tab}` : ''}`), [tab]);
  const cuentas = useCarga(() => (tab === 'cuenta' ? get('/cargues/estado-cuenta') : []), [tab]);
  const [ver, setVer] = useState(null);
  const pestanas = [['pendiente', 'Por autorizar'], ['autorizado', 'Por despachar'], ['despachado', 'Despachados'], ['', 'Todos'], ...(autoriza ? [['cuenta', 'Estado de cuenta']] : [])];
  return (
    <>
      <Header titulo="Cargues a rutas" atras="/mas" />
      <main>
        {cfg?.exigir_autorizacion_cargue === '1' ? <div className="mut" style={{ marginBottom: 8 }}>Cada cargue necesita autorización de Tesorería y Cartera antes de despacharse.</div> : <div className="mut" style={{ marginBottom: 8 }}>La autorización de cargues está desactivada (se activa en Ajustes).</div>}
        {can(user, 'inventario') && <button className="btn sec block" style={{ marginBottom: 10 }} onClick={() => ir('/inventario')}>📝 Solicitar un cargue (desde el inventario de la ruta)</button>}
        <div className="pestanas" style={{ overflowX: 'auto' }}>{pestanas.map(([k, t]) => <button key={k || 'todos'} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>)}</div>
        {tab === 'cuenta' ? (cuentas.loading || cuentas.error ? <Cargando s={cuentas} /> : cuentas.data.length === 0 ? <Vacio>No hay rutas</Vacio> : cuentas.data.map((e) => (
          <div key={e.ruta_id}><div className="bold" style={{ marginTop: 10 }}>Ruta {e.ruta} <span className="mut">· {e.bodega}</span></div><EstadoCuenta e={e} /></div>
        ))) : lista.loading || lista.error ? <Cargando s={lista} /> : lista.data.length === 0 ? <Vacio>No hay cargues en esta lista</Vacio> : (
          <div className="card list">{lista.data.map((c) => {
            const [t, cls] = ETIQUETA[c.estado];
            return (
              <div key={c.id} className="item" onClick={() => setVer(c.id)}>
                <div className="grow"><div className="bold">{num(c.id)} · Ruta {c.ruta}</div><div className="mut">{cuando(c.fecha)} · {c.productos} producto(s) · pidió {c.solicita}</div></div>
                <span className={'tag ' + cls}>{t}</span>
              </div>);
          })}</div>
        )}
      </main>
      {ver && <DetalleCargue id={ver} user={user} onClose={() => setVer(null)} onHecho={() => { setVer(null); lista.recargar(); }} />}
    </>
  );
}

function DetalleCargue({ id, user, onClose, onHecho }) {
  const s = useCarga(() => get(`/cargues/${id}`), [id]);
  const [nota, setNota] = useState('');
  const [ocupado, run] = useAccion();
  const c = s.data;
  const accion = (ruta, body, msg) => run(async () => { await post(`/cargues/${id}/${ruta}`, body); onHecho(); }, msg);
  const imprimir = () => run(() => imprimirDocumento((papel) => get(`/cargues/${id}/documento?formato=tirilla&papel=${papel}`), { alPdf: () => abrirDocumentoPdf(`/cargues/${id}/documento`, 'ticket') }), 'Enviado a la impresora');
  const ec = c && (c.estado_cuenta_actual || c.estado_cuenta);
  return (
    <Modal titulo={c ? `${num(c.id)} · Ruta ${c.ruta}` : 'Cargue'} onClose={onClose}>
      {s.loading || s.error ? <Cargando s={s} /> : (
        <>
          <div className="mut">{ETIQUETA[c.estado][0]} · pidió {c.solicita} el {cuando(c.fecha)}{c.autoriza ? ` · ${c.estado === 'rechazado' ? 'rechazó' : 'autorizó'} ${c.autoriza} el ${cuando(c.fecha_autoriza)}` : ''}{c.despacha ? ` · despachó ${c.despacha} el ${cuando(c.fecha_despacho)}` : ''}</div>
          {c.nota && <div style={{ marginTop: 6 }}>Nota: {c.nota}</div>}
          {c.nota_autoriza && <div style={{ marginTop: 6 }}>{c.estado === 'rechazado' ? 'Motivo del rechazo' : 'Observación de Tesorería'}: {c.nota_autoriza}</div>}
          <div className="card list" style={{ margin: '10px 0' }}>{c.items.map((i) => (
            <div key={i.id} className="item"><span className="grow">{i.nombre}</span><b>{i.presentacion ? `${qty(i.cantidad_pres)} ${i.presentacion}` : qty(i.cantidad)}</b></div>))}</div>
          {c.estado === 'pendiente' && can(user, 'autorizar_cargue') && <div className="bold">Estado de cuenta del vendedor</div>}
          {(c.estado === 'pendiente' ? can(user, 'autorizar_cargue') : true) && <EstadoCuenta e={ec} />}
          {c.estado === 'pendiente' && can(user, 'autorizar_cargue') && (
            <>
              <label className="f">{ec && !ec.al_dia ? 'Motivo para autorizar de todas formas (obligatorio) o para rechazar' : 'Observación (opcional) o motivo del rechazo'}
                <input value={nota} onChange={(e) => setNota(e.target.value)} />
              </label>
              <div className="row">
                <button className="btn grow" disabled={ocupado} onClick={() => accion('autorizar', { nota }, 'Cargue autorizado')}>✅ Autorizar</button>
                <button className="btn mal grow" disabled={ocupado} onClick={() => { if (!nota.trim()) return toast('Escribe el motivo del rechazo', true); accion('rechazar', { motivo: nota }, 'Cargue rechazado'); }}>Rechazar</button>
              </div>
            </>
          )}
          {c.estado === 'autorizado' && can(user, 'inventario') && <button className="btn block" disabled={ocupado} style={{ marginTop: 8 }} onClick={() => accion('despachar', null, 'Cargue despachado: la mercancía pasó a la ruta')}>🚛 Despachar a la ruta</button>}
          {['pendiente', 'autorizado'].includes(c.estado) && <button className="btn sec block" disabled={ocupado} style={{ marginTop: 8 }} onClick={() => accion('anular', null, 'Cargue anulado')}>Anular solicitud</button>}
          {c.estado === 'despachado' && (
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn grow" disabled={ocupado} onClick={imprimir}>🖨 Imprimir traslado</button>
              <button className="btn sec grow" onClick={() => abrirDocumentoPdf(`/cargues/${id}/documento`, 'carta').catch((e) => toast(e.message, true))}>📄 Ver PDF</button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
