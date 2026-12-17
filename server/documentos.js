// Documentos de la app (remisión de traslado, recibo de caja, cierre de caja, producto no conforme) en tres formatos:
// hoja carta (PDF), tirilla angosta (PDF) y líneas de texto para la impresora térmica (las codifica el celular, como la remisión de venta).
//
// Un documento se describe con un "spec":
//  { titulo, numero, fecha, estado: {texto, rojo}, datos: [[etiqueta, valor]], tabla: { cols: [{ t, w, a }], filas: [[...]] },
//    totales: [[etiqueta, valor]], notas: [texto], firmas: [etiqueta] }
import PDFDocument from 'pdfkit';

export const dinero = (v) => '$' + Math.round(Number(v) || 0).toLocaleString('es-CO');
export const cantidad = (v) => (Number.isInteger(+v) ? String(+v) : (+v).toFixed(2));

const partir = (texto, ancho) => {
  const lineas = [];
  for (const parrafo of String(texto ?? '').split('\n')) {
    let actual = '';
    for (let palabra of parrafo.split(/\s+/).filter(Boolean)) {
      while (palabra.length > ancho) { if (actual) { lineas.push(actual); actual = ''; } lineas.push(palabra.slice(0, ancho)); palabra = palabra.slice(ancho); }
      if (!palabra) continue;
      if (!actual) actual = palabra;
      else if (actual.length + 1 + palabra.length <= ancho) actual += ' ' + palabra;
      else { lineas.push(actual); actual = palabra; }
    }
    lineas.push(actual);
  }
  return lineas;
};
const par = (izq, der, ancho) => {
  const d = String(der);
  const i = String(izq).slice(0, Math.max(0, ancho - d.length - 1));
  return i + ' '.repeat(Math.max(1, ancho - i.length - d.length)) + d;
};

// ---------- líneas para tirilla (térmica y PDF angosto) ----------
export function documentoLineas(spec, cfg, papel = 80) {
  const W = Number(papel) === 58 ? 32 : 48;
  const out = [];
  const add = (t, x = {}) => out.push({ t, ...x });
  const centro = (t, x = {}) => partir(t, W).forEach((l) => add(l, { a: 'c', ...x }));
  centro(cfg.negocio || 'Mi Pan', { b: true });
  if (cfg.nit) centro(`NIT/CC: ${cfg.nit}`);
  if (cfg.telefono) centro(`Tel: ${cfg.telefono}`);
  add('-'.repeat(W));
  centro(spec.titulo, { b: true, g: true });
  centro(`No. ${spec.numero}`, { b: true });
  centro(String(spec.fecha || '').slice(0, 16));
  if (spec.estado) centro(`*** ${spec.estado.texto} ***`, { b: true });
  add('-'.repeat(W));
  for (const [k, v] of spec.datos || []) partir(`${k}: ${v ?? '—'}`, W).forEach((l) => add(l));
  if (spec.tabla?.filas?.length) {
    add('-'.repeat(W));
    for (const f of spec.tabla.filas) {
      partir(String(f[0]), W).forEach((l) => add(l));
      const resto = f.slice(1).filter((x) => x !== '' && x != null).join('  ');
      if (resto) add(par('', resto, W));
    }
  }
  if (spec.totales?.length) {
    add('-'.repeat(W));
    for (const [k, v] of spec.totales) add(par(k, v, W), { b: true });
  }
  for (const n of spec.notas || []) { add(''); partir(n, W).forEach((l) => add(l)); }
  for (const f of spec.firmas || []) { add(''); add(''); add('_'.repeat(W - 4)); add(f); }
  if (spec.pie) { add(''); centro(spec.pie); }
  return out;
}

// Tirilla en PDF (se usa cuando el celular no tiene impresora térmica): las mismas líneas, en letra de máquina
export function documentoTicket(spec, cfg, papel = 80) {
  const ancho = Number(papel) === 58 ? 164 : 226;
  const lineas = documentoLineas(spec, cfg, papel);
  const cols = Number(papel) === 58 ? 32 : 48;
  const M = 8, tam = (ancho - M * 2) / (cols * 0.6), alto = lineas.length * (tam + 3) + M * 2 + 30;
  const doc = new PDFDocument({ size: [ancho, alto], margin: 0 });
  let y = M;
  for (const l of lineas) {
    doc.font(l.b ? 'Courier-Bold' : 'Courier').fontSize(l.g ? tam * 1.25 : tam);
    doc.text(l.t, M, y, { width: ancho - M * 2, align: l.a === 'c' ? 'center' : 'left', lineBreak: false });
    y += tam + 3;
  }
  doc.end();
  return doc;
}

// ---------- hoja carta ----------
export function documentoCarta(spec, cfg) {
  const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
  const L = 40, W = 532;
  doc.font('Helvetica-Bold').fontSize(18).text(cfg.negocio || 'Mi Pan', L, 40);
  doc.font('Helvetica').fontSize(9).fillColor('#444');
  if (cfg.nit) doc.text(`NIT/CC: ${cfg.nit}`);
  if (cfg.direccion) doc.text(cfg.direccion);
  if (cfg.telefono) doc.text(`Tel: ${cfg.telefono}`);
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(15).text(spec.titulo, L, 40, { width: W, align: 'right' });
  doc.fontSize(13).text(`No. ${spec.numero}`, L, 60, { width: W, align: 'right' });
  doc.font('Helvetica').fontSize(9).text(`Fecha: ${String(spec.fecha || '').slice(0, 16)}`, L, 80, { width: W, align: 'right' });
  if (spec.estado) doc.font('Helvetica-Bold').fillColor(spec.estado.rojo ? '#c00' : '#15803d').fontSize(11).text(spec.estado.texto, L, 96, { width: W, align: 'right' }).fillColor('#000');
  let y = 125;
  doc.moveTo(L, y).lineTo(L + W, y).strokeColor('#999').stroke(); y += 8;
  doc.font('Helvetica').fontSize(10);
  for (const [k, v] of spec.datos || []) {
    doc.font('Helvetica-Bold').text(`${k}: `, L, y, { continued: true, width: W }).font('Helvetica').text(String(v ?? '—'));
    y = doc.y + 2;
  }
  y += 6;
  if (spec.tabla?.filas?.length) {
    const cols = spec.tabla.cols; const tot = cols.reduce((a, c) => a + c.w, 0);
    const xs = []; let acc = L; for (const c of cols) { xs.push(acc); acc += (c.w / tot) * W; }
    const anchos = cols.map((c) => (c.w / tot) * W);
    doc.rect(L, y, W, 18).fill('#eef2f8').fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(9);
    cols.forEach((c, i) => doc.text(c.t, xs[i] + 4, y + 5, { width: anchos[i] - 8, align: c.a === 'r' ? 'right' : 'left', lineBreak: false }));
    y += 22; doc.font('Helvetica').fontSize(9.5);
    for (const f of spec.tabla.filas) {
      if (y > 700) { doc.addPage(); y = 40; }
      const h = Math.max(...f.map((v, i) => doc.heightOfString(String(v ?? ''), { width: anchos[i] - 8 }))) + 6;
      f.forEach((v, i) => doc.text(String(v ?? ''), xs[i] + 4, y + 2, { width: anchos[i] - 8, align: cols[i].a === 'r' ? 'right' : 'left' }));
      y += h; doc.moveTo(L, y - 2).lineTo(L + W, y - 2).strokeColor('#ddd').stroke();
    }
    y += 6;
  }
  for (const [k, v] of spec.totales || []) {
    doc.font('Helvetica-Bold').fontSize(11).text(`${k}: ${v}`, L, y, { width: W, align: 'right' }); y = doc.y + 3;
  }
  for (const n of spec.notas || []) { y += 6; doc.font('Helvetica').fontSize(9.5).fillColor('#333').text(n, L, y, { width: W }); y = doc.y; }
  doc.fillColor('#000');
  if (spec.firmas?.length) {
    if (y > 640) { doc.addPage(); y = 40; }
    y = Math.max(y + 50, 640);
    const ancho = W / spec.firmas.length;
    spec.firmas.forEach((f, i) => {
      const x = L + i * ancho + 10;
      doc.moveTo(x, y).lineTo(x + ancho - 30, y).strokeColor('#000').stroke();
      doc.font('Helvetica').fontSize(9).text(f, x, y + 4, { width: ancho - 30, align: 'center' });
    });
  }
  if (spec.pie) doc.font('Helvetica').fontSize(7.5).fillColor('#555').text(spec.pie, L, 740, { width: W, align: 'center' });
  doc.end();
  return doc;
}

// Responde la petición según el formato: ?formato=carta | ticket (PDF angosto) | tirilla (JSON con las líneas para la impresora térmica)
export function servirDocumento(req, res, spec, cfg, nombreArchivo) {
  const papel = req.query.papel === '58' ? 58 : 80;
  if (req.query.formato === 'tirilla') return res.json({ ancho: papel === 58 ? 32 : 48, renglones: documentoLineas(spec, cfg, papel) });
  const doc = req.query.formato === 'carta' ? documentoCarta(spec, cfg) : documentoTicket(spec, cfg, papel);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${nombreArchivo}.pdf"`);
  doc.pipe(res);
}
