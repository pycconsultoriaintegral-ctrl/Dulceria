import { useState } from 'react';
import { get, post, money, useCarga, hoyStr } from '../lib.js';
import { Header, Cargando, Vacio, Modal, Campo, toast, useAccion } from '../ui.jsx';
import { BotonesDocumento } from '../documentos.jsx';

const numRC = (id) => `RC-${String(id).padStart(6, '0')}`;
const numCC = (id) => `CC-${String(id).padStart(6, '0')}`;

// Caja de Tesorería: recibir el efectivo de los vendedores (recibo de caja) y cerrar la caja del auxiliar
export function Caja() {
  const [tab, setTab] = useState('pendientes');
  return (
    <>
      <Header titulo="Caja de Tesorería" atras="/mas" />
      <main>
        <div className="pestanas" style={{ overflowX: 'auto' }}>
          {[['pendientes', 'Por recibir'], ['recibos', 'Recibos de hoy'], ['cierre', 'Mi cierre de caja']].map(([k, t]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>)}
        </div>
        {tab === 'pendientes' && <Pendientes />}
        {tab === 'recibos' && <Recibos />}
        {tab === 'cierre' && <Cierre />}
      </main>
    </>
  );
}

function Pendientes() {
  const s = useCarga(() => get('/caja/pendientes'), []);
  const [sel, setSel] = useState(null);
  const [libre, setLibre] = useState(false);
  return (
    <>
      <div className="mut" style={{ marginBottom: 8 }}>Cierres de vendedores con efectivo entregado que aún no tienen recibo de caja.</div>
      <button className="btn sec block" style={{ marginBottom: 10 }} onClick={() => setLibre(true)}>+ Recibo sin cierre (otro valor)</button>
      {s.loading || s.error ? <Cargando s={s} /> : s.data.length === 0 ? <Vacio>✅ No hay efectivo pendiente de recibir</Vacio> : (
        <div className="card list">{s.data.map((c) => (
          <div key={c.id} className="item" onClick={() => setSel(c)}>
            <div className="grow"><div className="bold">Ruta {c.ruta}</div><div className="mut">{c.fecha} · {c.vendedor || '—'} · esperado {money(c.esperado)}</div></div>
            <div className="right"><b>{money(c.entregado)}</b>{c.diferencia ? <div className={c.diferencia < 0 ? 'mal' : 'warn'} style={{ fontSize: 12 }}>dif. {money(c.diferencia)}</div> : null}</div>
          </div>))}</div>
      )}
      {sel && <Recibir cierre={sel} onClose={() => setSel(null)} onHecho={() => { setSel(null); s.recargar(); }} />}
      {libre && <Recibir onClose={() => setLibre(false)} onHecho={() => { setLibre(false); s.recargar(); }} />}
    </>
  );
}

function Recibir({ cierre, onClose, onHecho }) {
  const [valor, setValor] = useState(cierre ? String(cierre.entregado) : '');
  const [ruta, setRuta] = useState('');
  const [nota, setNota] = useState('');
  const rutas = useCarga(() => (cierre ? [] : get('/cargues/estado-cuenta')), []);
  const [ocupado, run] = useAccion();
  const [hecho, setHecho] = useState(null);
  if (hecho) return (
    <Modal titulo="Recibo de caja creado" onClose={onHecho}>
      <div className="ok bold" style={{ marginBottom: 8 }}>✅ {numRC(hecho)} registrado</div>
      <BotonesDocumento url={`/caja/recibos/${hecho}/documento`} />
      <button className="btn sec block" style={{ marginTop: 8 }} onClick={onHecho}>Listo</button>
    </Modal>
  );
  return (
    <Modal titulo={cierre ? `Recibir de Ruta ${cierre.ruta}` : 'Recibo de caja'} onClose={onClose}>
      {cierre && <div className="mut">Cierre del {cierre.fecha}: el vendedor declaró {money(cierre.entregado)} (esperado {money(cierre.esperado)}). Escribe lo que realmente recibes.</div>}
      {!cierre && (
        <label className="f">Ruta
          <select value={ruta} onChange={(e) => setRuta(e.target.value)}><option value="">— elegir —</option>{(rutas.data || []).map((r) => <option key={r.ruta_id} value={r.ruta_id}>Ruta {r.ruta}</option>)}</select>
        </label>
      )}
      <Campo label="Valor recibido en efectivo" inputMode="numeric" value={valor} onChange={(e) => setValor(e.target.value)} />
      <Campo label="Nota (opcional)" value={nota} onChange={(e) => setNota(e.target.value)} />
      <button className="btn block" disabled={ocupado || !valor || (!cierre && !ruta)}
        onClick={() => run(async () => { const r = await post('/caja/recibos', { cierre_id: cierre?.id, ruta_id: ruta ? Number(ruta) : undefined, valor: Number(valor), nota }); setHecho(r.id); }, 'Recibo de caja creado')}>Recibir y crear recibo</button>
    </Modal>
  );
}

function Recibos() {
  const [fecha, setFecha] = useState(hoyStr());
  const s = useCarga(() => get(`/caja/recibos?fecha=${fecha}`), [fecha]);
  const [sel, setSel] = useState(null);
  const total = (s.data || []).filter((r) => !r.anulado).reduce((a, r) => a + r.valor, 0);
  return (
    <>
      <Campo label="Fecha" type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
      {s.loading || s.error ? <Cargando s={s} /> : s.data.length === 0 ? <Vacio>Sin recibos este día</Vacio> : (
        <>
          <div className="card"><div className="mut">Total recibido</div><div className="big">{money(total)}</div></div>
          <div className="card list">{s.data.map((r) => (
            <div key={r.id} className="item" onClick={() => setSel(r)}>
              <div className="grow"><div className="bold" style={{ textDecoration: r.anulado ? 'line-through' : 'none' }}>{numRC(r.id)} · Ruta {r.ruta}</div><div className="mut">{r.fecha.slice(11, 16)} · {r.recibe}{r.cierre_caja_id ? ` · cerrado en ${numCC(r.cierre_caja_id)}` : ''}</div></div>
              <b>{money(r.valor)}</b>
            </div>))}</div>
        </>
      )}
      {sel && <DetalleRecibo r={sel} onClose={() => setSel(null)} onHecho={() => { setSel(null); s.recargar(); }} />}
    </>
  );
}

function DetalleRecibo({ r, onClose, onHecho }) {
  const [motivo, setMotivo] = useState('');
  const [ocupado, run] = useAccion();
  return (
    <Modal titulo={`${numRC(r.id)} · Ruta ${r.ruta}`} onClose={onClose}>
      <div className="big">{money(r.valor)}</div>
      <div className="mut">{r.concepto} · recibió {r.recibe} · {r.fecha.slice(0, 16)}</div>
      {r.nota && <div style={{ marginTop: 6 }}>Nota: {r.nota}</div>}
      {r.anulado ? <div className="mal" style={{ marginTop: 6 }}>Anulado: {r.motivo_anulacion}</div> : (
        <>
          <BotonesDocumento url={`/caja/recibos/${r.id}/documento`} clase="" />
          {!r.cierre_caja_id && (
            <div style={{ marginTop: 12 }}>
              <Campo label="Anular este recibo (escribe el motivo)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              <button className="btn sec block" disabled={ocupado || !motivo.trim()} onClick={() => run(async () => { await post(`/caja/recibos/${r.id}/anular`, { motivo }); onHecho(); }, 'Recibo anulado')}>Anular recibo</button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function Cierre() {
  const act = useCarga(() => get('/caja/cierre-actual'), []);
  const hist = useCarga(() => get('/caja/cierres'), []);
  const [contado, setContado] = useState('');
  const [nota, setNota] = useState('');
  const [ocupado, run] = useAccion();
  const [ver, setVer] = useState(null);
  const d = act.data;
  const dif = d && contado !== '' ? Number(contado) - d.total : 0;
  return (
    <>
      {act.loading || act.error ? <Cargando s={act} /> : (
        <div className="card">
          <div className="bold">Recibos sin cerrar</div>
          <div className="big">{money(d.total)}</div>
          <div className="mut">{d.cantidad} recibo(s) tuyos todavía sin cierre de caja</div>
          {d.cantidad > 0 && (
            <>
              <Campo label="Efectivo que cuentas en caja" inputMode="numeric" value={contado} onChange={(e) => setContado(e.target.value)} />
              {contado !== '' && <div className={dif === 0 ? 'ok' : 'mal'} style={{ marginBottom: 8 }}>{dif === 0 ? '✅ Cuadra' : `Diferencia: ${money(dif)}`}</div>}
              <Campo label={dif !== 0 ? 'Nota (obligatoria: explica la diferencia)' : 'Nota (opcional)'} value={nota} onChange={(e) => setNota(e.target.value)} />
              <button className="btn block" disabled={ocupado || contado === ''} onClick={() => run(async () => { const r = await post('/caja/cierre', { contado: Number(contado), nota }); setContado(''); setNota(''); act.recargar(); hist.recargar(); setVer(r.id); }, 'Cierre de caja guardado')}>Cerrar mi caja</button>
            </>
          )}
        </div>
      )}
      <h3 style={{ margin: '14px 0 6px' }}>Cierres anteriores</h3>
      {hist.loading || hist.error ? <Cargando s={hist} /> : hist.data.length === 0 ? <Vacio>Aún no hay cierres de caja</Vacio> : (
        <div className="card list">{hist.data.map((c) => (
          <div key={c.id} className="item" onClick={() => setVer(c.id)}>
            <div className="grow"><div className="bold">{numCC(c.id)}</div><div className="mut">{c.fecha.slice(0, 16)} · {c.auxiliar} · {c.recibos} recibo(s)</div></div>
            <div className="right"><b>{money(c.total)}</b>{c.diferencia ? <div className="mal" style={{ fontSize: 12 }}>dif. {money(c.diferencia)}</div> : null}</div>
          </div>))}</div>
      )}
      {ver && <Modal titulo={`Cierre de caja ${numCC(ver)}`} onClose={() => setVer(null)}><BotonesDocumento url={`/caja/cierres/${ver}/documento`} /></Modal>}
    </>
  );
}
