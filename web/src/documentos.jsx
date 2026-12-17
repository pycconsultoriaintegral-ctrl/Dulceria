import { get, abrirDocumentoPdf } from './lib.js';
import { imprimirDocumento } from './impresora.js';
import { toast, useAccion } from './ui.jsx';

// Botones para imprimir en la térmica del celular o ver el PDF de un documento que arma el servidor (recibo de caja, cierre, traslado…)
export function BotonesDocumento({ url, clase = '' }) {
  const [ocupado, run] = useAccion();
  return (
    <div className={'row ' + clase}>
      <button className="btn grow" disabled={ocupado} onClick={() => run(() => imprimirDocumento((papel) => get(`${url}?formato=tirilla&papel=${papel}`), { alPdf: () => abrirDocumentoPdf(url, 'ticket') }), 'Enviado a la impresora')}>🖨 Imprimir</button>
      <button className="btn sec grow" onClick={() => abrirDocumentoPdf(url, 'carta').catch((e) => toast(e.message, true))}>📄 Ver PDF</button>
    </div>
  );
}
