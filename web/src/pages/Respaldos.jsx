import { get, useCarga, descargar } from '../lib.js';
import { Header, Cargando, Vacio, useAccion } from '../ui.jsx';

const cuando = (iso) => (iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
const hace = (iso) => { const h = (Date.now() - new Date(iso).getTime()) / 3600000; return h < 1 ? 'hace menos de 1 hora' : h < 48 ? `hace ${Math.round(h)} h` : `hace ${Math.round(h / 24)} días`; };

// Control de respaldos: que el administrador vea que la información digitada está a salvo (y se entere si algo falla)
export function Respaldos() {
  const s = useCarga(() => get('/respaldos'), []);
  const [ocupado, run] = useAccion();
  const d = s.data;
  return (
    <>
      <Header titulo="Respaldos" atras="/mas" />
      <main>
        {s.loading || s.error ? <Cargando s={s} /> : !d.disponible ? <div className="card mal">{d.alertas[0]}</div> : (
          <>
            {d.alertas.length === 0
              ? <div className="card" style={{ borderLeft: '4px solid #15803d' }}><div className="bold ok">✅ La información está respaldada</div><div className="mut">Se hace una copia verificada cada {d.cada_horas} horas y otra en Google Drive cada noche.</div></div>
              : <div className="card" style={{ borderLeft: '4px solid #b91c1c' }}><div className="bold mal">⚠ Atención: hay respaldos con problemas</div>{d.alertas.map((a) => <div key={a} style={{ marginTop: 6 }}>• {a}</div>)}</div>}
            <div className="grid2" style={{ marginBottom: 12 }}>
              <div className="kpi"><div className="l">Último respaldo (servidor)</div><div className="v" style={{ fontSize: 18 }}>{d.copias[0] ? hace(d.copias[0].fecha) : 'ninguno'}</div>
                <div className="l">{d.estado?.ok ? `${d.estado.tablas?.remisiones ?? 0} remisiones · ${d.estado.tablas?.clientes ?? 0} clientes · verificado` : d.estado ? 'falló' : ''}</div></div>
              <div className="kpi"><div className="l">Copia en Google Drive</div><div className={'v ' + (d.drive?.ok ? 'ok' : 'warn')} style={{ fontSize: 18 }}>{d.drive ? (d.drive.ok ? hace(d.drive.fecha) : 'falló') : 'sin registro'}</div>
                <div className="l">{d.drive?.archivo ?? ''}</div></div>
            </div>
            <div className="card">
              <div className="bold">Guardar una copia en tu computador</div>
              <div className="mut" style={{ margin: '4px 0 10px' }}>Genera una copia nueva de toda la información en este momento. Guárdala en un lugar seguro (por ejemplo, tu Drive personal).</div>
              <button className="btn block" disabled={ocupado} onClick={() => run(() => descargar('/respaldos/descargar', 'respaldo-mipan-pos.db'), 'Copia descargada')}>⬇ Descargar copia ahora</button>
            </div>
            <div className="card list"><h3 style={{ padding: '10px 12px 0' }}>Copias en el servidor ({d.total})</h3>
              {d.copias.length === 0 ? <Vacio>Aún no hay copias</Vacio> : d.copias.map((c) => (
                <div key={c.archivo} className="item"><span className="grow"><span className="bold">{cuando(c.fecha)}</span><div className="mut" style={{ fontSize: 12 }}>{c.archivo}</div></span><span className="mut">{mb(c.bytes)}</span></div>))}
            </div>
          </>
        )}
      </main>
    </>
  );
}
