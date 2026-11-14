'use strict';
const config = require('./config');
const { db } = require('./db');

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const min = (ms) => (ms == null ? null : Math.round(ms / 6e3) / 10);
const fechaLocal = (t) => new Date(t + config.tzOffsetMin * 60e3).toISOString().slice(0, 10);

function metricas(desde, hasta) {
  const leads = db.prepare(`
    SELECT l.*, p.nombre AS producto, p.categoria
    FROM leads l LEFT JOIN catalogo p ON p.id = l.producto_id
    WHERE l.created_at >= ? AND l.created_at < ?`).all(desde, hasta);
  const users = db.prepare('SELECT id, nombre, rol, activo FROM users').all();
  const ev = db.prepare("SELECT tipo, user_id, lead_id FROM events WHERE created_at >= ? AND created_at < ? AND tipo IN ('liberado_timeout','alerta_gerencia','tomado')").all(desde, hasta);

  const resp = leads.filter((l) => l.primera_respuesta_at).map((l) => l.primera_respuesta_at - l.created_at);
  const vendidos = leads.filter((l) => l.resultado === 'vendido');

  const totales = {
    leads: leads.length,
    atendidos: resp.length,
    sin_atender_ahora: leads.filter((l) => l.estado === 'pendiente').length,
    vendidos: vendidos.length,
    monto_usd: vendidos.reduce((s, l) => s + (l.monto_usd || 0), 0),
    perdidos: leads.filter((l) => l.resultado === 'perdido').length,
    conversion: leads.length ? vendidos.length / leads.length : 0,
    respuesta_mediana_min: min(median(resp)),
    respuesta_promedio_min: min(avg(resp)),
    alertas_gerencia: ev.filter((e) => e.tipo === 'alerta_gerencia').length,
    timeouts: ev.filter((e) => e.tipo === 'liberado_timeout').length,
  };

  const porVendedor = users.filter((u) => u.activo || leads.some((l) => l.asignado_a === u.id)).map((u) => {
    const suyos = leads.filter((l) => l.asignado_a === u.id);
    const respondio = leads.filter((l) => l.primera_respuesta_por === u.id);
    const tiempos = respondio.map((l) => l.primera_respuesta_at - (l.asignado_at && l.asignado_at <= l.primera_respuesta_at ? l.asignado_at : l.created_at));
    const v = suyos.filter((l) => l.resultado === 'vendido');
    return {
      id: u.id, nombre: u.nombre, rol: u.rol,
      leads: suyos.length,
      tomados: ev.filter((e) => e.tipo === 'tomado' && e.user_id === u.id).length,
      respondidos: respondio.length,
      respuesta_mediana_min: min(median(tiempos)),
      timeouts: ev.filter((e) => e.tipo === 'liberado_timeout' && e.user_id === u.id).length,
      abiertos: suyos.filter((l) => l.estado === 'asignado').length,
      vendidos: v.length,
      monto_usd: v.reduce((s, l) => s + (l.monto_usd || 0), 0),
      conversion: suyos.length ? v.length / suyos.length : 0,
    };
  }).filter((r) => r.leads || r.respondidos || r.rol === 'vendedor');

  const agrupar = (key) => {
    const m = new Map();
    for (const l of leads) {
      const k = l[key] || 'Sin identificar';
      const r = m.get(k) || { nombre: k, leads: 0, vendidos: 0, monto_usd: 0 };
      r.leads++;
      if (l.resultado === 'vendido') { r.vendidos++; r.monto_usd += l.monto_usd || 0; }
      m.set(k, r);
    }
    return [...m.values()].sort((a, b) => b.leads - a.leads);
  };

  const dias = new Map();
  for (let t = desde; t < hasta && dias.size < 400; t += 864e5) dias.set(fechaLocal(t), 0);
  for (const l of leads) { const k = fechaLocal(l.created_at); dias.set(k, (dias.get(k) || 0) + 1); }

  return {
    desde, hasta, totales, porVendedor,
    porOrigen: agrupar('origen'),
    porProducto: agrupar('producto').slice(0, 20),
    porCategoria: agrupar('categoria'),
    porDia: [...dias.entries()].map(([fecha, leads]) => ({ fecha, leads })),
  };
}

// Exportación con las columnas de la hoja CLIENTES de la planilla
function exportarCSV(desde, hasta) {
  const rows = db.prepare(`
    SELECT l.id, l.created_at, l.origen, l.etapa, l.estado, l.resultado, l.monto_usd, l.cerrado_at,
           l.primera_respuesta_at, c.nombre, c.telefono, c.localidad, c.provincia,
           u.nombre AS vendedor, r.nombre AS respondio, p.nombre AS producto, p.categoria
    FROM leads l JOIN contacts c ON c.id = l.contact_id
    LEFT JOIN users u ON u.id = l.asignado_a
    LEFT JOIN users r ON r.id = l.primera_respuesta_por
    LEFT JOIN catalogo p ON p.id = l.producto_id
    WHERE l.created_at >= ? AND l.created_at < ? ORDER BY l.id`).all(desde, hasta);
  const fecha = (t) => (t ? fechaLocal(t).split('-').reverse().join('/') : '');
  const hora = (t) => (t ? new Date(t + config.tzOffsetMin * 60e3).toISOString().slice(11, 16) : '');
  const head = ['ID', 'Alta', 'Hora', 'Vendedor', 'Nombre', 'Teléfono', 'Localidad', 'Provincia', 'Categoría', 'Producto',
    'Origen', 'Etapa', 'Estado', 'Respondió', 'Min. a 1ª respuesta', 'Resultado', 'Monto USD', 'Cierre'];
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    // evita inyección de fórmulas al abrir en Excel
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [head.join(';')];
  for (const r of rows) {
    lines.push([
      r.id, fecha(r.created_at), hora(r.created_at), r.vendedor, r.nombre, r.telefono, r.localidad, r.provincia,
      r.categoria, r.producto, r.origen, r.etapa, r.estado, r.respondio,
      r.primera_respuesta_at ? Math.round((r.primera_respuesta_at - r.created_at) / 60e3) : '',
      r.resultado, r.monto_usd != null ? String(r.monto_usd).replace('.', ',') : '', fecha(r.cerrado_at),
    ].map(esc).join(';'));
  }
  return '﻿' + lines.join('\r\n');
}

module.exports = { metricas, exportarCSV };
