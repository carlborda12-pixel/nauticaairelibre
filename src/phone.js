'use strict';
// Normalización de teléfonos argentinos. WhatsApp informa los celulares como
// 549 + área + número (ej. 5493764123456). La planilla usa 10 dígitos sin 0 ni 15.

function telefonoNacional(waId) {
  let d = String(waId || '').replace(/\D/g, '');
  if (d.startsWith('549')) d = d.slice(3);
  else if (d.startsWith('54')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  return d.length > 10 ? d.slice(-10) : d;
}

// Convierte lo que escriba un humano ("0376 15-412-3456", "+54 9 376...") a wa_id
function aWaId(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('549')) return d;
  if (d.startsWith('54')) return '549' + d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  // quitar el 15 después del código de área (área de 2 a 4 dígitos)
  if (d.length === 12) {
    for (const len of [2, 3, 4]) {
      if (d.slice(len, len + 2) === '15') { d = d.slice(0, len) + d.slice(len + 2); break; }
    }
  }
  return '549' + d;
}

function formatear(waId) {
  const n = telefonoNacional(waId);
  if (n.length !== 10) return '+' + String(waId);
  // área de 2, 3 o 4 dígitos: mostramos 3+7 como aproximación legible
  return `${n.slice(0, 3)} ${n.slice(3, 6)}-${n.slice(6)}`;
}

function zonaDe(waId, zonas) {
  if (!zonas?.activo) return null;
  const n = telefonoNacional(waId);
  for (const z of zonas.lista || []) {
    if ((z.prefijos || []).some((p) => p && n.startsWith(String(p).trim()))) return z;
  }
  return null;
}

module.exports = { telefonoNacional, aWaId, formatear, zonaDe };
