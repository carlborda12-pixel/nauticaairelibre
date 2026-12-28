'use strict';
/* Náutica Aire Libre · Leads — panel web (JS plano, sin build). ApexTech */

const S = {
  me: null, cfg: null, vista: 'pool', q: '', leads: [], counts: {}, sel: null, det: null,
  catalogo: [], porCodigo: new Map(), skew: 0, nota: false, prevPool: null, prevUnread: null, renderedLead: null,
};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ahora = () => Date.now() + S.skew;
const esAdmin = () => S.me?.rol === 'admin';

// ---------- DOM helper (todo el texto va por textContent: sin inyección) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // vía CSSOM: compatible con la CSP (sin estilos inline)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// ---------- Avatares, etiquetas y tema ----------
function iniciales(nombre, wa) {
  const p = String(nombre || '').trim().split(/\s+/).filter((x) => /[\p{L}\d]/u.test(x));
  if (p.length >= 2) return (p[0][0] + p[p.length - 1][0]).toUpperCase();
  if (p.length === 1) return p[0].slice(0, 2).toUpperCase();
  return String(wa || '').slice(-2) || '?';
}
function avatar(nombre, wa) {
  let n = 0; for (const ch of String(wa || nombre || '')) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return h('span', { class: `av av-${n % 6}`, 'aria-hidden': 'true' }, iniciales(nombre, wa));
}
function claseOrigen(o) {
  const t = String(o || '').toLowerCase();
  if (t.includes('instagram')) return 'badge badge-ig';
  if (t.includes('facebook')) return 'badge badge-fb';
  return 'badge';
}
function aplicarTema(t) {
  document.documentElement.dataset.tema = t;
  try { localStorage.setItem('nal-tema', t); } catch { /* sin almacenamiento */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'oscuro' ? '#0D1424' : '#FFFFFF');
  const b = document.getElementById('btn-tema');
  if (b) b.setAttribute('aria-label', t === 'oscuro' ? 'Cambiar a modo día' : 'Cambiar a modo noche');
}
document.addEventListener('DOMContentLoaded', () => {
  aplicarTema(document.documentElement.dataset.tema === 'oscuro' ? 'oscuro' : 'claro');
  document.getElementById('btn-tema')?.addEventListener('click', () =>
    aplicarTema(document.documentElement.dataset.tema === 'oscuro' ? 'claro' : 'oscuro'));
});

// ---------- API ----------
// Toda la comunicación pasa por backend.js (Supabase)
async function api(method, path, body) {
  let data;
  try { data = await window.backend.api(method, path, body); }
  catch (e) {
    if (e instanceof window.backend.SesionVencida && path !== '/login') { mostrarLogin(); throw new Error('Sesión vencida'); }
    throw e;
  }
  if (data && data.ahora) S.skew = data.ahora - Date.now();
  return data ?? { ok: true };
}

let toastT;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show${err ? ' err' : ''}`;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.className = 'toast'; }, err ? 5000 : 2600);
}
const intentar = (fn) => async (...a) => { try { await fn(...a); } catch (e) { if (e.message !== 'Sesión vencida') toast(e.message, true); } };

// ---------- Formatos ----------
const pad = (n) => String(n).padStart(2, '0');
const hora = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fecha = (t) => new Date(t).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const fechaHora = (t) => `${fecha(t)} ${hora(t)}`;
const fechaLarga = (t) => new Date(t).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const diaLargo = (t) => {
  const d = new Date(t); const hoy = new Date();
  const ayer = new Date(); ayer.setDate(hoy.getDate() - 1);
  if (d.toDateString() === hoy.toDateString()) return 'Hoy';
  if (d.toDateString() === ayer.toDateString()) return 'Ayer';
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
};
function hace(t) {
  const s = Math.max(0, (ahora() - t) / 1000);
  if (s < 60) return 'recién';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return hora(t);
  if (s < 7 * 86400) return new Date(t).toLocaleDateString('es-AR', { weekday: 'short' });
  return fecha(t);
}
function reloj(ms) {
  const neg = ms < 0; ms = Math.abs(ms);
  const m = Math.floor(ms / 60000); const s = Math.floor((ms % 60000) / 1000);
  const txt = m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)}` : `${pad(m)}:${pad(s)}`;
  return neg ? `+${txt}` : txt;
}
const usd = (n) => `USD ${Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;
const pct = (x) => `${Math.round((x || 0) * 100)}%`;
const minTxt = (m) => (m == null ? '—' : m < 1 ? '< 1 min' : m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1).replace('.', ',')} h`);
const telFmt = (wa) => { const d = String(wa || '').replace(/^549/, ''); return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}` : `+${wa}`; };

// ---------- Diálogo ----------
function dialogo({ titulo, cuerpo = [], ok = 'Aceptar', cancelar = 'Cancelar', peligro = false }) {
  const dlg = $('#dlg'); const form = $('#dlg-form');
  form.replaceChildren(
    h('h3', null, titulo), ...cuerpo,
    h('div', { class: 'actions' },
      cancelar && h('button', { class: 'btn', value: 'cancel', type: 'submit', formnovalidate: true }, cancelar),
      h('button', { class: `btn ${peligro ? 'btn-danger' : 'btn-primary'}`, value: 'ok', type: 'submit' }, ok)),
  );
  dlg.showModal();
  setTimeout(() => form.querySelector('input,select,textarea')?.focus(), 30);
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? new FormData(form) : null), { once: true });
  });
}

// ---------- Sesión ----------
function mostrarLogin() {
  $('#v-app').hidden = true; $('#v-login').hidden = false;
  window.backend.cerrarRealtime(); S.rt = false;
  setTimeout(() => $('#f-login [name=usuario]').focus(), 30);
  accesoDemo();
}

// En la demostración: se entra directo como Gerencia, sin clave
let demoInfo = null;
async function infoDemo() {
  if (demoInfo) return demoInfo;
  try { demoInfo = await window.backend.api('GET', '/demo-info'); } catch { demoInfo = { demo: false }; }
  return demoInfo;
}
async function cambiarUsuarioDemo(usuario) {
  const info = await infoDemo();
  await api('POST', '/login', { usuario, clave: info.clave });
  S.rt = false; S.sel = null; S.prevPool = null; S.prevUnread = null; S.renderedLead = null;
  if (location.hash && location.hash !== '#bandeja') location.hash = 'bandeja';
  await iniciar();
}
async function accesoDemo() {
  const box = $('#demo-access');
  const info = await infoDemo();
  if (!info?.demo) { box.hidden = true; return; }
  if (!sessionStorage.getItem('nal_salio')) { try { await cambiarUsuarioDemo('gerencia'); return; } catch { /* muestra los botones */ } }
  const entrar = intentar(async (usuario) => {
    await api('POST', '/login', { usuario, clave: info.clave });
    await iniciar();
  });
  box.replaceChildren(
    h('p', null, h('b', null, 'Demostración. '), 'Entrá con un clic como:'),
    h('div', { class: 'grid' }, info.usuarios.map((u) => h('button', { class: 'btn', type: 'button', onclick: () => entrar(u.usuario) },
      u.nombre, ' ', h('small', null, u.rol === 'admin' ? '(gerencia)' : '(vendedor)')))),
    h('a', { class: 'cli', href: '/cliente.html', target: '_blank', rel: 'noopener' }, '📱 Abrir el simulador de cliente (escribí como comprador)'),
  );
  box.hidden = false;
}

$('#f-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    await api('POST', '/login', { usuario: fd.get('usuario'), clave: fd.get('clave') });
    e.target.reset();
    await iniciar();
  } catch (err) { $('#login-error').textContent = err.message; }
});

$('#btn-logout').addEventListener('click', intentar(async () => { await api('POST', '/logout'); try { sessionStorage.setItem('nal_salio', '1'); } catch { /* sin almacenamiento */ } mostrarLogin(); }));
$('#btn-clave').addEventListener('click', () => cambiarClave(false));
$('#btn-video').addEventListener('click', () => pedirLinkVideo());

async function cambiarClave(obligatorio) {
  const fd = await dialogo({
    titulo: obligatorio ? 'Elegí tu clave personal' : 'Cambiar clave',
    cuerpo: [
      obligatorio && h('p', { class: 'muted' }, 'Es tu primer ingreso. Cambiá la clave inicial por una que solo sepas vos (mínimo 8 caracteres).'),
      h('label', null, 'Clave actual', h('input', { name: 'actual', type: 'password', required: true, autocomplete: 'current-password' })),
      h('label', null, 'Clave nueva', h('input', { name: 'nueva', type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
    ],
    ok: 'Guardar', cancelar: obligatorio ? null : 'Cancelar',
  });
  if (!fd) return;
  try {
    await api('POST', '/me/clave', { actual: fd.get('actual'), nueva: fd.get('nueva') });
    toast('Clave actualizada.');
    S.me.debe_cambiar_pass = false;
  } catch (e) { toast(e.message, true); if (obligatorio) cambiarClave(true); }
}

async function iniciar() {
  let me;
  try { me = await api('GET', '/me'); } catch { return; }
  S.me = me.user; S.cfg = me;
  $('#v-login').hidden = true; $('#v-app').hidden = false;
  $('#user-name').textContent = `${S.me.nombre} ▾`;
  $('#demo-badge').hidden = !me.demo;
  $('#demo-cliente').hidden = !me.demoMode;
  $('#demo-ver').hidden = !me.demoMode;
  if (me.demoMode) {
    const info = await infoDemo();
    const sel = $('#demo-user');
    sel.replaceChildren(...(info.usuarios || []).map((u) => h('option', { value: u.usuario, selected: u.nombre === S.me.nombre }, `${u.nombre}${u.rol === 'admin' ? ' (gerencia)' : ' (vendedor)'}`)));
    sel.onchange = intentar(async () => { await cambiarUsuarioDemo(sel.value); toast(`Ahora ves el sistema como ${S.me.nombre}.`); });
  }
  for (const el of $$('[data-admin]')) el.hidden = !esAdmin();
  if (!S.catalogo.length) {
    const { productos } = await api('GET', '/catalogo');
    S.catalogo = productos;
    S.porCodigo = new Map(productos.map((p) => [p.codigo, p]));
    $('#dl-productos').replaceChildren(...productos.map((p) => h('option', { value: `${p.codigo} · ${p.nombre}` }, p.categoria)));
  }
  conectarStream();
  prepararPush();
  if (S.me.debe_cambiar_pass) cambiarClave(true);
  if (!esAdmin() && S.vista === 'todos') S.vista = 'pool';
  if (!esAdmin() && repartoGerencia() && S.vista === 'pool') S.vista = 'mios';
  prepararPestanasReparto();
  ruta();
}

// Con reparto por gerencia: los vendedores no tienen bolsa y gerencia la ve como «Sin asignar»
function prepararPestanasReparto() {
  const b = $('[data-vista=pool]'); if (!b) return;
  b.hidden = repartoGerencia() && !esAdmin();
  b.firstChild.textContent = repartoGerencia() ? 'Sin asignar ' : 'Sin tomar ';
  if (b.hidden && S.vista === 'pool') S.vista = 'mios';
}
const textoPool = (resta) => (repartoGerencia() ? (resta < 0 ? `Sin asignar ${reloj(resta)}` : `Sin asignar · ${reloj(resta)}`)
  : (resta < 0 ? `Sin atender ${reloj(resta)}` : `Sin tomar · ${reloj(resta)}`));

// Menús desplegables: se cierran al tocar afuera o con Escape
document.addEventListener('click', (e) => { for (const d of $$('details.dropdown[open]')) if (!d.contains(e.target)) d.open = false; });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const d of $$('details.dropdown[open]')) { d.open = false; d.querySelector('summary')?.focus(); }
  if ($('#d-side.open') && !$('#dlg').open) abrirFicha(false);
});

// ---------- Rutas ----------
window.addEventListener('hashchange', ruta);
function ruta() {
  if (!S.me) return;
  const hsh = location.hash.slice(1) || 'bandeja';
  let [tab, id, sub] = hsh.split('/');
  if (tab === 'lead') { S.sel = Number(id) || null; tab = 'bandeja'; if (sub === 'equipo') S.panelPedido = 'equipo'; } else if (tab === 'bandeja') S.sel = null;
  if ((tab === 'metricas' || tab === 'config') && !esAdmin()) tab = 'bandeja';
  if (!['bandeja', 'metricas', 'links', 'config'].includes(tab)) tab = 'bandeja';
  for (const a of $$('#tabs a')) a.classList.toggle('active', a.dataset.tab === tab);
  for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== tab;
  $('#v-app').classList.toggle('en-chat', tab === 'bandeja' && !!S.sel);
  if (tab === 'bandeja') { cargarLista(); if (S.sel) abrirLead(S.sel); else cerrarDetalle(); }
  if (tab === 'metricas') iniciarMetricas();
  if (tab === 'links') iniciarLinks();
  if (tab === 'config') cargarConfig();
}

// ---------- Tiempo real ----------
function conectarStream() {
  if (S.rt) return;
  S.rt = true;
  window.backend.realtime((id) => programarRefresco(id), alLlegarEquipo).catch(() => { S.rt = false; });
}
let refT = null; const pendientesRef = new Set();
function programarRefresco(id) {
  pendientesRef.add(id);
  clearTimeout(refT);
  refT = setTimeout(() => {
    const ids = [...pendientesRef]; pendientesRef.clear();
    if ($('[data-panel=bandeja]').hidden) return;
    cargarLista();
    if (S.sel && (ids.includes(S.sel) || ids.includes(0))) abrirLead(S.sel, { silencioso: true });
  }, 250);
}

// ---------- Sonido y título ----------
let audioCtx;
function beep() {
  try {
    audioCtx = audioCtx || new AudioContext();
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.35);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.4);
  } catch { /* sin audio */ }
}
function actualizarTitulo() {
  const n = (S.counts.pool || 0) + (S.counts.mios_no_leidos || 0);
  document.title = `${n ? `(${n}) ` : ''}Náutica Aire Libre · Leads`;
}

// ---------- Lista ----------
$$('#vistas button').forEach((b) => b.addEventListener('click', () => { S.vista = b.dataset.vista; S.leads = []; S.seleccion = null; cargarLista(); }));
let qT;
$('#q').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value.trim(); S.leads = []; cargarLista(); }, 250); });

// Se piden de a 60; al refrescar se mantiene la cantidad que ya se cargó (hasta 300)
const cargarLista = intentar(async () => {
  const limite = Math.min(Math.max(S.leads.length, 60), 300);
  const data = await api('GET', `/leads?vista=${S.vista}&q=${encodeURIComponent(S.q)}&limite=${limite}${S.linea ? `&linea=${S.linea}` : ''}`);
  S.leads = data.leads; S.counts = data.counts; S.hayMas = data.hay_mas;
  if (S.prevPool != null && data.counts.pool > S.prevPool) beep();
  else if (S.prevUnread != null && data.counts.mios_no_leidos > S.prevUnread) beep();
  S.prevPool = data.counts.pool; S.prevUnread = data.counts.mios_no_leidos;
  renderLista();
  actualizarTitulo();
});

// Nombre con el que el cliente figura en WhatsApp; el número solo si el usuario puede verlo
const nombreCliente = (x) => x.nombre || (x.wa_id ? telFmt(x.wa_id) : 'Cliente sin nombre');

// ---------- Asignar varias consultas (gerencia) ----------
function renderBarraSeleccion() {
  const bar = $('#sel-bar'); if (!bar) return;
  const btnSel = $('#btn-sel');
  if (!esAdmin() || S.vista === 'cerrados') { bar.replaceChildren(); bar.hidden = true; btnSel.hidden = true; S.seleccion = null; return; }
  btnSel.hidden = false;
  btnSel.classList.toggle('on', !!S.seleccion);
  btnSel.onclick = () => { S.seleccion = S.seleccion ? null : new Set(); renderLista(); renderBarraSeleccion(); };
  if (!S.seleccion) { bar.replaceChildren(); bar.hidden = true; return; }
  bar.hidden = false;
  const n = S.seleccion.size;
  const dest = h('select', { 'aria-label': 'Vendedor' }, S.cfg.usuarios.filter((u) => u.activo !== false).map((u) => h('option', { value: u.id }, `${u.nombre}${u.rol === 'admin' ? ' (gerencia)' : ''}`)));
  bar.replaceChildren(
    h('span', { class: 'sel-n' }, n === 0 ? 'Tocá las consultas' : n === 1 ? '1 seleccionada' : `${n} seleccionadas`),
    dest,
    h('button', { class: 'btn btn-sm btn-primary', disabled: n === 0, onclick: intentar(async () => {
      const asignadas = await api('POST', '/leads/asignar', { ids: [...S.seleccion], user_id: dest.value });
      toast(`${asignadas} ${asignadas === 1 ? 'consulta asignada' : 'consultas asignadas'} a ${dest.selectedOptions[0].textContent}.`);
      S.seleccion = null; renderBarraSeleccion(); cargarLista();
    }) }, 'Asignar'),
    h('button', { class: 'btn btn-sm btn-ghost', onclick: () => { S.seleccion = null; renderLista(); renderBarraSeleccion(); } }, 'Cancelar'));
}

const cargarMas = intentar(async (e) => {
  const ult = S.leads.at(-1); if (!ult) return;
  const btn = e?.currentTarget; if (btn) btn.disabled = true;
  try {
    const data = await api('GET', `/leads?vista=${S.vista}&q=${encodeURIComponent(S.q)}&antes=${ult.orden}&antes_id=${ult.id}&limite=60${S.linea ? `&linea=${S.linea}` : ''}`);
    const ya = new Set(S.leads.map((l) => l.id));
    S.leads = [...S.leads, ...data.leads.filter((l) => !ya.has(l.id))]; S.hayMas = data.hay_mas;
    renderLista();
  } finally { if (btn) btn.disabled = false; }
});

function badgeReloj(l) {
  if (l.estado === 'pendiente') {
    const resta = (l.vence_at || l.created_at) - ahora();
    return h('span', { class: `badge ${resta < 0 ? 'badge-crit' : 'badge-warn'}`, dataset: { vence: l.vence_at || '', modo: 'pool' } }, textoPool(resta));
  }
  if (l.estado === 'asignado' && !l.primera_respuesta_at && l.vence_at) {
    const resta = l.vence_at - ahora();
    return h('span', { class: `badge ${resta < 5 * 60e3 ? 'badge-crit' : 'badge-warn'}`, dataset: { vence: l.vence_at, modo: 'resp' } }, `Responder · ${reloj(resta)}`);
  }
  if (l.resultado === 'vendido') return h('span', { class: 'badge badge-good' }, `Vendido ${usd(l.monto_usd)}`);
  if (l.resultado === 'perdido') return h('span', { class: 'badge' }, 'Perdida');
  return null;
}

function previewTexto(l) {
  if (!l.ultimo_texto && !l.ultimo_tipo) return '';
  const pre = l.ultimo_dir === 'out' ? '↩ ' : '';
  const ICONOS = { audio: '🎤 Audio', image: '📷 Foto', video: '🎬 Video', document: '📎', sticker: 'Sticker', location: '', contacts: '' };
  if (l.ultimo_tipo && !['text', 'auto', 'template'].includes(l.ultimo_tipo)) return `${pre}${ICONOS[l.ultimo_tipo] ?? `[${l.ultimo_tipo}]`} ${l.ultimo_texto || ''}`.trim();
  return pre + (l.ultimo_texto || '');
}

function renderLista() {
  for (const b of $$('#vistas button')) b.classList.toggle('active', b.dataset.vista === S.vista);
  renderBarraSeleccion();
  renderFiltroLinea();
  $('#q').placeholder = esAdmin() ? 'Buscar nombre, teléfono, embarcación o provincia' : 'Buscar nombre, embarcación o provincia';
  $('#c-pool').textContent = S.counts.pool ?? 0;
  $('#c-pool').classList.toggle('hot', (S.counts.pool || 0) > 0);
  $('#c-mios').textContent = S.counts.mios ?? 0;
  $('#c-mios').classList.toggle('hot', (S.counts.mios_no_leidos || 0) > 0);
  $('#c-todos').textContent = S.counts.todos ?? 0;
  const ul = $('#lista');
  if (!S.leads.length) {
    const vacio = { pool: repartoGerencia() ? 'No hay consultas sin asignar. 👌' : 'No hay consultas sin tomar. 👌', mios: 'No tenés consultas abiertas.', todos: 'No hay consultas abiertas.', cerrados: 'Todavía no hay consultas cerradas.' };
    ul.replaceChildren(h('li', { class: 'list-empty' }, S.q ? 'Sin resultados.' : vacio[S.vista]));
    return;
  }
  const selec = S.seleccion;
  const abrir = (l) => {
    if (selec) { if (l.estado === 'cerrado') return; selec.has(l.id) ? selec.delete(l.id) : selec.add(l.id); renderLista(); renderBarraSeleccion(); return; }
    location.hash = `lead/${l.id}`;
  };
  ul.replaceChildren(...S.leads.map((l) => h('li', {
    class: `lead-item ${claseEstado(l)}${l.id === S.sel && !selec ? ' sel' : ''}${selec?.has(l.id) ? ' checked' : ''}${l.no_leidos && (l.asignado_a === S.me.id) ? ' unread' : ''}`,
    onclick: () => abrir(l),
    tabindex: 0, onkeydown: (e) => { if (e.key === 'Enter' || (selec && e.key === ' ')) { e.preventDefault(); abrir(l); } },
    'aria-selected': selec ? String(selec.has(l.id)) : null,
  },
  selec ? h('span', { class: `av chk${selec.has(l.id) ? ' on' : ''}`, 'aria-hidden': 'true' }, selec.has(l.id) ? '✓' : '') : avatar(l.nombre, l.wa_id || `lead${l.id}`),
  h('span', { class: 'nm' }, nombreCliente(l)),
  h('span', { class: 'tm' }, hace(l.ultimo_in_at || l.created_at)),
  h('span', { class: 'pv' }, previewTexto(l)),
  h('span', { class: 'meta' },
    badgeReloj(l),
    l.equipo_no_leidos > 0 && h('span', { class: 'badge badge-team', title: 'Mensajes nuevos del chat del equipo' }, `Equipo ${l.equipo_no_leidos}`),
    h('span', { class: 'mt' }, ...metaLead(l))),
  )), S.hayMas ? h('li', { class: 'list-more' }, h('button', { class: 'btn btn-block', onclick: cargarMas }, 'Cargar más consultas')) : '');
}

// ---------- Líneas de WhatsApp (un número por provincia) ----------
const lineasActivas = () => (S.cfg.lineas || []).filter((x) => x.activa);
const variasLineas = () => lineasActivas().length > 1;
const telLinea = (t) => (t ? `+${t.slice(0, 2)} ${telFmt(t)}` : '');
function renderFiltroLinea() {
  let sel = $('#f-linea');
  if (!variasLineas()) { sel?.remove(); if (S.linea) { S.linea = null; } return; }
  if (!sel) {
    sel = h('select', { id: 'f-linea', class: 'f-linea', 'aria-label': 'Filtrar por línea', onchange: (e) => { S.linea = Number(e.target.value) || null; S.leads = []; S.seleccion = null; cargarLista(); } });
    $('.list-tools').after(sel);
  }
  sel.replaceChildren(h('option', { value: '' }, 'Todas las líneas'), ...lineasActivas().map((x) => h('option', { value: x.id, selected: x.id === S.linea }, x.nombre)));
}

// Color de la barra lateral según de quién es la consulta
function claseEstado(l) {
  if (l.estado === 'pendiente') return 'st-pool';
  if (l.estado === 'cerrado') return l.resultado === 'vendido' ? 'st-vendido' : 'st-cerrado';
  return l.asignado_a === S.me.id ? 'st-mio' : 'st-otro';
}
const ORIGEN_CORTO = { 'Instagram publicación': 'IG publicación', 'Instagram historia': 'IG historia', 'Anuncio Instagram': 'Anuncio IG', 'Anuncio Facebook': 'Anuncio FB', 'Directo (sin link)': 'Directo' };
function metaLead(l) {
  const partes = [
    h('span', { title: l.producto || '' }, l.producto || 'Sin producto'),
    variasLineas() && l.linea && h('span', { class: 'ln', title: 'Línea por la que entró' }, l.linea),
    l.origen !== 'Directo (sin link)' && h('span', { class: `o ${claseOrigen(l.origen).replace('badge ', '')}`, title: l.origen }, ORIGEN_CORTO[l.origen] || l.origen),
    esAdmin() && l.asignado_nombre && l.estado !== 'pendiente' && h('span', { class: 'who-tag', title: 'La atiende' }, l.asignado_nombre),
  ].filter(Boolean);
  return partes.flatMap((x, i) => (i ? [h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), x] : [x]));
}

// Relojes en vivo
setInterval(() => {
  for (const el of $$('[data-vence]')) {
    const v = Number(el.dataset.vence); if (!v) continue;
    const resta = v - ahora();
    if (el.dataset.modo === 'pool') {
      el.textContent = textoPool(resta);
      el.className = `badge ${resta < 0 ? 'badge-crit' : 'badge-warn'}`;
    } else if (el.dataset.modo === 'resp') {
      el.textContent = resta < 0 ? (repartoGerencia() ? 'Se avisó a gerencia' : 'Vuelve a la bolsa…') : `Responder · ${reloj(resta)}`;
      el.className = `badge ${resta < 5 * 60e3 ? 'badge-crit' : 'badge-warn'}`;
    } else if (el.dataset.modo === 'banner') {
      el.textContent = resta < 0 ? 'se terminó el tiempo' : reloj(resta);
    }
  }
}, 1000);

// ---------- Detalle ----------
function cerrarDetalle() {
  S.sel = null; S.det = null; S.renderedLead = null;
  $('#t-bandeja').classList.remove('has-detail');
  $('#detalle').replaceChildren(h('div', { class: 'empty' },
    h('p', { class: 'empty-title' }, 'Elegí una consulta'),
    repartoGerencia()
      ? h('p', null, esAdmin() ? ['Las consultas nuevas aparecen en ', h('b', null, 'Sin asignar'), ': elegí a qué vendedor se la pasás.'] : ['Acá aparecen las consultas que gerencia te asigna.'])
      : h('p', null, 'Las consultas nuevas aparecen en ', h('b', null, 'Sin tomar'), '. El primero que la toma o responde se la queda.')));
  renderLista();
}

// Une lo recibido con lo que ya estaba cargado (por ejemplo, mensajes anteriores pedidos a mano)
function unirMensajes(prev, nuevo) {
  if (!prev || prev.lead.id !== nuevo.lead.id) return nuevo;
  const porId = new Map(prev.mensajes.map((m) => [m.id, m]));
  for (const m of nuevo.mensajes) porId.set(m.id, m);
  nuevo.mensajes = [...porId.values()].sort((a, b) => a.created_at - b.created_at || a.id - b.id);
  nuevo.mensajes_hay_mas = prev.mensajes_hay_mas;
  return nuevo;
}

const cargarAnteriores = intentar(async (e) => {
  const d = S.det; const primero = d.mensajes[0]; if (!primero) return;
  const btn = e?.currentTarget; if (btn) btn.disabled = true;
  const box = $('#d-msgs'); const alto = box.scrollHeight; const pos = box.scrollTop;
  try {
    const r = await api('GET', `/leads/${d.lead.id}/anteriores?antes=${primero.id}`);
    if (S.det !== d) return;
    d.mensajes = [...r.mensajes, ...d.mensajes]; d.mensajes_hay_mas = r.hay_mas;
    renderMensajes();
    box.scrollTop = box.scrollHeight - alto + pos;
  } finally { if (btn) btn.disabled = false; }
});

async function abrirLead(id, { silencioso = false } = {}) {
  if (S.grab && S.grab.lead !== id) { cortarGrabacion(S.grab); if (S.grab.url) URL.revokeObjectURL(S.grab.url); S.grab = null; $('#d-composer').dataset.on = ''; }
  try {
    S.det = unirMensajes(S.det, await api('GET', `/leads/${id}`));
    S.sel = id;
    $('#t-bandeja').classList.add('has-detail');
    renderDetalle();
    renderLista();
  } catch (e) {
    const perdido = /otro vendedor|No existe/.test(e.message);
    if (!silencioso || perdido) toast(perdido && silencioso ? 'Otro vendedor tomó esta consulta.' : e.message, true);
    if (perdido) location.hash = 'bandeja';
  }
}

const puedoEditar = () => { const l = S.det.lead; return esAdmin() || (l.estado === 'asignado' && l.asignado_a === S.me.id); };
const puedoEscribir = () => { const l = S.det.lead; return l.estado === 'pendiente' || puedoEditar(); };

function renderDetalle() {
  const d = S.det; const l = d.lead;
  const cont = $('#detalle');
  if (S.renderedLead !== l.id) {
    S.nota = false; S.editCard = null;
    S.panel = S.panelPedido || 'cliente'; S.panelPedido = null; S.equipo = null;
    cont.replaceChildren(
      h('div', { class: 'chat' },
        h('div', { class: 'chat-head', id: 'd-head' }),
        h('div', { class: 'chat-tabs', role: 'tablist', id: 'd-tabs' }),
        h('div', { class: 'chat-panel', id: 'p-cliente', role: 'tabpanel' },
          h('div', { id: 'd-banners' }),
          h('div', { class: 'msgs', id: 'd-msgs' }),
          h('div', { id: 'd-composer' })),
        h('div', { class: 'chat-panel', id: 'p-equipo', role: 'tabpanel' },
          h('div', { class: 'estado-bar eb-team eq-help' }, h('span', { class: 'ico ico-lock', 'aria-hidden': 'true' }), h('span', { class: 'eb-txt' }, esAdmin()
            ? 'Chat interno con el vendedor: el cliente no lo ve.'
            : 'Chat interno con gerencia: el cliente no lo ve.')),
          h('div', { class: 'msgs eq-msgs', id: 'e-msgs' }),
          h('div', { id: 'e-composer' }))),
      h('aside', { class: 'side', id: 'd-side', 'aria-label': 'Datos de la consulta y del cliente' }));
    S.renderedLead = l.id;
    renderComposer(true);
    renderComposerEquipo();
    if (S.panel === 'equipo') cargarEquipo();
  } else {
    if (S.panelPedido) { const p = S.panelPedido; S.panelPedido = null; cambiarPanel(p); }
    renderComposer(false);
  }
  renderHead(); renderTabs(); renderBanners(); renderMensajes();
  if (!$('#d-side').contains(document.activeElement)) renderSide();
}

function renderHead() {
  const l = S.det.lead; const c = S.det.contacto;
  const tomar = intentar(async () => { await api('POST', `/leads/${l.id}/tomar`); toast('¡Es tuya! Respondé antes de que corra el reloj.'); abrirLead(l.id); });
  const reabrir = intentar(async () => { await api('POST', `/leads/${l.id}/reabrir`); abrirLead(l.id); });
  const mia = l.estado === 'asignado' && l.asignado_a === S.me.id;
  const ajena = l.estado === 'asignado' && l.asignado_a !== S.me.id;
  const asignarTxt = l.asignado_a ? 'Reasignar' : 'Asignar';

  // Una sola acción principal, según el momento de la consulta
  let principal = null;
  if (l.estado === 'pendiente' && repartoGerencia()) principal = esAdmin() ? h('button', { class: 'btn btn-primary', onclick: reasignarLead }, 'Asignar') : null;
  else if (l.estado === 'pendiente') principal = h('button', { class: 'btn btn-primary', onclick: tomar }, 'Tomar');
  else if (mia || (ajena && puedoEditar() && !esAdmin())) principal = h('button', { class: 'btn btn-good', onclick: marcarVenta }, 'Vendido');
  else if (ajena && esAdmin()) principal = h('button', { class: 'btn btn-primary', onclick: reasignarLead }, 'Reasignar');
  else if (l.estado === 'cerrado' && puedoEditarCerrado()) principal = h('button', { class: 'btn', onclick: reabrir }, 'Reabrir');

  // El resto va al menú "Más"
  const items = [];
  if (esAdmin() && l.estado !== 'cerrado' && !(ajena && esAdmin()) && !(l.estado === 'pendiente' && repartoGerencia())) items.push(['ico-user-plus', asignarTxt, reasignarLead]);
  if (esAdmin() && l.estado === 'pendiente' && repartoGerencia()) items.push(['ico-user', 'Atenderla yo', tomar]);
  if (l.estado === 'asignado' && puedoEditar()) {
    if (ajena && esAdmin()) items.push(['ico-trophy', 'Marcar vendido', marcarVenta]);
    items.push(['ico-x', 'Marcar perdida', marcarPerdido]);
    items.push(['ico-undo', repartoGerencia() ? 'Devolver a gerencia' : 'Devolver a la bolsa', liberarLead]);
  }
  items.push(['ico-download', 'Guardar chat', guardarChat]);
  const menu = h('details', { class: 'dropdown menu-mas' },
    h('summary', { class: 'btn', title: 'Más acciones', 'aria-label': 'Más acciones' }, h('span', { class: 'ico ico-dots', 'aria-hidden': 'true' }), h('span', { class: 'lbl' }, 'Más')),
    h('div', { class: 'dropdown-menu' }, items.map(([ico, txt, fn]) => h('button', { type: 'button', onclick: (e) => { e.target.closest('details').open = false; fn(); } },
      h('span', { class: `ico ${ico}`, 'aria-hidden': 'true' }), txt))));

  const tel = c.wa_id ? h('a', { href: `tel:+${c.wa_id}` }, `+${c.wa_id.slice(0, 2)} ${c.telefono_fmt}`)
    : h('span', { class: 'oculto', title: 'Gerencia ocultó los números de los clientes' }, h('span', { class: 'ico ico-lock', 'aria-hidden': 'true' }), 'Número oculto');
  const ubic = [c.localidad, c.provincia].filter(Boolean).join(', ');
  const sub = [variasLineas() && l.linea && h('span', { class: 'ln', title: 'Se responde desde este número' }, `Línea ${l.linea}`),
    tel, ubic && h('span', null, ubic), l.producto && h('span', { class: 'prod' }, l.producto)].filter(Boolean);
  $('#d-head').replaceChildren(
    h('button', { class: 'btn icon-btn back', onclick: () => { location.hash = 'bandeja'; }, 'aria-label': 'Volver a la bandeja' }, h('span', { class: 'ico ico-back', 'aria-hidden': 'true' })),
    avatar(c.nombre, c.wa_id || `lead${l.id}`),
    h('div', { class: 'who' },
      h('strong', null, c.nombre || (c.wa_id ? c.telefono_fmt : 'Cliente sin nombre')),
      h('span', { class: 'sub' }, ...sub.flatMap((x, i) => (i ? [h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), x] : [x])))),
    h('div', { class: 'chat-actions' },
      principal, menu,
      h('button', { class: 'btn icon-btn btn-info', onclick: () => abrirFicha(true), title: 'Datos del cliente y la consulta', 'aria-label': 'Datos del cliente y la consulta' }, h('span', { class: 'ico ico-info', 'aria-hidden': 'true' }))));
}
function abrirFicha(abrir) { $('#d-side')?.classList.toggle('open', abrir); }
const repartoGerencia = () => S.cfg?.reparto === 'gerencia';
const puedoEditarCerrado = () => esAdmin() || S.det.lead.asignado_a === S.me.id;

function renderBanners() {
  const l = S.det.lead;
  const plantilla = S.cfg.plantilla && puedoEditar() && h('button', { class: 'btn btn-sm', onclick: intentar(async () => { await api('POST', `/leads/${l.id}/plantilla`); toast('Plantilla enviada.'); abrirLead(l.id); }) }, 'Enviar plantilla');
  const reloj1 = l.vence_at ? h('b', { dataset: { vence: l.vence_at, modo: 'banner' } }, reloj(l.vence_at - ahora())) : null;
  let tipo; let ico; let txt;
  if (l.estado === 'cerrado') {
    tipo = l.resultado === 'vendido' ? 'good' : 'mute'; ico = l.resultado === 'vendido' ? 'ico-trophy' : 'ico-x';
    txt = [l.resultado === 'vendido' ? `Vendida · ${usd(l.monto_usd)}` : 'Cerrada como perdida', '. Si el cliente vuelve a escribir, se abre una consulta nueva.'];
  } else if (!S.det.ventana_abierta) {
    tipo = 'warn'; ico = 'ico-clock';
    txt = ['Pasaron más de 24 h del último mensaje del cliente: solo se le puede escribir con una plantilla.', plantilla];
  } else if (l.estado === 'pendiente') {
    tipo = 'warn'; ico = 'ico-bolt';
    txt = repartoGerencia() ? ['Sin asignar: tocá ', h('b', null, 'Asignar'), ' y elegí qué vendedor la atiende. El cliente queda con ese vendedor.']
      : ['Sin tomar: el primero que responde o toca ', h('b', null, 'Tomar'), ' se la queda.'];
  } else if (!l.primera_respuesta_at && reloj1) {
    tipo = 'warn'; ico = 'ico-clock';
    txt = l.asignado_a === S.me.id ? ['Respondé en ', reloj1, repartoGerencia() ? ' o se le avisa a gerencia.' : ' o vuelve a la bolsa.'] : [`La atiende ${l.asignado_nombre}: tiene `, reloj1, ' para responder.'];
  } else if (l.asignado_a !== S.me.id) {
    tipo = 'info'; ico = 'ico-user';
    txt = [`La atiende ${l.asignado_nombre}${l.motivo_asignacion ? ` (${l.motivo_asignacion})` : ''}.`];
  }
  $('#d-banners').replaceChildren(...(tipo ? [h('div', { class: `estado-bar eb-${tipo}`, role: 'status' }, h('span', { class: `ico ${ico}`, 'aria-hidden': 'true' }), h('span', { class: 'eb-txt' }, ...txt.filter(Boolean)))] : []));
}

function tick(m) {
  if (m.direccion !== 'out') return null;
  const map = { sent: ['✓', ''], delivered: ['✓✓', ''], read: ['✓✓', 'tick-read'], failed: ['⚠ no enviado', 'tick-fail'], simulado: ['demo', ''], celular: ['📱 celular', ''] };
  const [t, cls] = map[m.estado] || ['', ''];
  return h('span', { class: cls, title: m.error || m.estado || '' }, t);
}

// Las fotos/audios se bajan con la sesión (fetch + blob) y se cargan cuando llegan
function conMedia(el, id, attr = 'src') {
  window.backend.media(id).then((u) => { el[attr] = u; }).catch(() => { el.replaceWith(document.createTextNode('[archivo no disponible]')); });
  return el;
}
function contenidoMsg(m) {
  const id = m.media_id;
  if (m.tipo === 'image' && id) return [conMedia(h('img', { alt: 'Imagen' }), id), m.cuerpo && h('div', null, m.cuerpo)];
  if (m.tipo === 'video' && id) return [conMedia(h('video', { controls: true, preload: 'metadata' }), id), m.cuerpo && h('div', null, m.cuerpo)];
  if (m.tipo === 'audio' && id) return [conMedia(h('audio', { controls: true }), id)];
  if ((m.tipo === 'document' || m.tipo === 'sticker') && id) return [conMedia(h('a', { target: '_blank', rel: 'noopener' }, `📎 ${m.cuerpo || 'Archivo'}`), id, 'href')];
  return [m.cuerpo || ''];
}

function renderMensajes() {
  const box = $('#d-msgs');
  const pegado = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const items = []; let ultimoDia = null;
  if (S.det.mensajes_hay_mas) items.push(h('div', { class: 'more-msgs' }, h('button', { class: 'btn btn-sm', onclick: cargarAnteriores }, 'Ver mensajes anteriores')));
  for (const m of S.det.mensajes) {
    const dia = new Date(m.created_at).toDateString();
    if (dia !== ultimoDia) { items.push(h('div', { class: 'day-sep' }, diaLargo(m.created_at))); ultimoDia = dia; }
    const autor = m.direccion === 'nota' ? `📝 Nota de ${m.autor || '?'}` : m.direccion === 'out' ? (m.tipo === 'auto' ? 'Respuesta automática' : m.autor || (m.estado === 'celular' ? 'Desde el celular' : '')) : '';
    items.push(h('div', { class: `msg ${m.direccion}${m.tipo === 'auto' ? ' auto' : ''}` },
      contenidoMsg(m),
      h('div', { class: 'ft' }, autor && h('span', { class: 'au' }, autor), h('span', null, hora(m.created_at)), tick(m))));
  }
  box.replaceChildren(...items);
  if (pegado || !box.dataset.ok) { box.scrollTop = box.scrollHeight; box.dataset.ok = '1'; }
}

function renderComposer(nuevo) {
  const wrap = $('#d-composer');
  const habilitado = S.det.lead.estado !== 'cerrado' && puedoEscribir();
  if (!habilitado) { wrap.replaceChildren(); wrap.dataset.on = ''; return; }
  if (S.grab && S.grab.lead === S.sel) return;  // grabando un audio: no se toca la barra
  const textoBoton = () => (S.nota ? 'Guardar nota' : S.det.lead.estado === 'pendiente' && !matchMedia('(max-width: 760px)').matches ? 'Responder y tomar' : 'Enviar');
  if (!nuevo && wrap.dataset.on) {
    const btn = $('#c-send'); if (btn) btn.textContent = textoBoton();
    return;
  }
  wrap.dataset.on = '1';
  const ta = h('textarea', { id: 'c-text', rows: 2, placeholder: matchMedia('(pointer: coarse), (max-width: 760px)').matches ? 'Escribí tu respuesta…' : 'Escribí tu respuesta… (Enter envía, Shift+Enter salto de línea)', maxlength: 4096 });
  const enviar = intentar(async () => {
    const texto = ta.value.trim(); if (!texto) return;
    const btn = $('#c-send'); btn.disabled = true;
    try {
      if (S.nota) await api('POST', `/leads/${S.sel}/notas`, { texto });
      else await api('POST', `/leads/${S.sel}/mensajes`, { texto });
      ta.value = ''; autosize();
      await abrirLead(S.sel, { silencioso: true });
    } finally { btn.disabled = false; ta.focus(); }
  });
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; };
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); enviar(); } });
  const modo = (nota) => h('button', { type: 'button', role: 'tab', class: `cm${nota ? ' cm-nota' : ''}${S.nota === nota ? ' active' : ''}`, 'aria-selected': String(S.nota === nota),
    onclick: () => {
      if (S.nota === nota) return;
      S.nota = nota;
      form.classList.toggle('is-nota', S.nota);
      for (const b of form.querySelectorAll('.cm')) { const on = b.classList.contains('cm-nota') === S.nota; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); }
      ta.placeholder = S.nota ? 'Nota para el equipo: el cliente no la ve' : placeholderResp;
      $('#c-send').textContent = textoBoton();
      ta.focus();
    } }, nota ? 'Nota interna' : 'Responder');
  const placeholderResp = ta.placeholder;
  const form = h('div', { class: `composer${S.nota ? ' is-nota' : ''}` },
    h('div', { class: 'cm-modes', role: 'tablist', 'aria-label': 'Tipo de mensaje' }, modo(false), modo(true), h('span', { class: 'cm-hint' }, 'El cliente no ve las notas')),
    h('div', { class: 'cm-box' },
      h('span', { id: 'c-media', class: 'media-tools' },
        h('button', { class: 'btn icon-btn btn-ghost', type: 'button', id: 'c-adj', title: 'Adjuntar foto, video, audio o documento', 'aria-label': 'Adjuntar archivo', onclick: elegirArchivo }, h('span', { class: 'ico ico-clip', 'aria-hidden': 'true' })),
        h('button', { class: 'btn icon-btn btn-ghost', type: 'button', id: 'c-mic', title: 'Grabar un audio para el cliente', 'aria-label': 'Grabar audio', onclick: grabarAudio }, h('span', { class: 'ico ico-mic', 'aria-hidden': 'true' })),
        h('button', { class: 'btn icon-btn btn-ghost', type: 'button', id: 'c-video', title: 'Invitar al cliente a una videollamada', 'aria-label': 'Invitar a videollamada', onclick: invitarVideollamada }, h('span', { class: 'ico ico-video', 'aria-hidden': 'true' }))),
      ta,
      h('button', { class: 'btn btn-primary', id: 'c-send', onclick: enviar }, textoBoton())));
  // Pegar una captura o arrastrar un archivo al chat también lo adjunta
  ta.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f && !S.nota) { e.preventDefault(); prepararArchivo(f); } });
  wrap.ondragover = (e) => { if (!S.nota && e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); wrap.classList.add('drop'); } };
  wrap.ondragleave = () => wrap.classList.remove('drop');
  wrap.ondrop = (e) => { wrap.classList.remove('drop'); const f = e.dataTransfer?.files?.[0]; if (f && !S.nota) { e.preventDefault(); prepararArchivo(f); } };
  wrap.replaceChildren(form);
}

// ---------- Videollamada por link ----------
// WhatsApp todavía no permite videollamadas a un número conectado a la API:
// el vendedor le manda al cliente su link fijo (Meet, Zoom, Jitsi) como un mensaje más.
async function pedirLinkVideo({ obligatorio = false } = {}) {
  const fd = await dialogo({
    titulo: 'Tu link de videollamada',
    cuerpo: [
      h('p', { class: 'muted' }, obligatorio
        ? 'Para invitar a un cliente necesitás un link de videollamada propio. Se carga una sola vez y queda guardado.'
        : 'Es el link que les llega a los clientes cuando los invitás a una videollamada.'),
      h('ol', { class: 'pasos-link small' },
        h('li', null, 'Entrá a ', h('b', null, 'meet.google.com'), ' con tu cuenta de Google.'),
        h('li', null, 'Tocá ', h('b', null, 'Nueva reunión'), ' → ', h('b', null, 'Crear una reunión para más tarde'), '.'),
        h('li', null, 'Copiá el link y pegalo acá. Sirve para todas tus videollamadas.')),
      h('label', null, 'Link', h('input', { name: 'link', type: 'text', value: S.me.link_video || '', placeholder: 'https://meet.google.com/abc-defg-hij', required: obligatorio, inputmode: 'url', autocomplete: 'off' })),
      h('p', { class: 'small muted' }, 'También sirve un link de Zoom o Jitsi.' + (obligatorio ? '' : ' Dejalo vacío para borrarlo.')),
    ],
    ok: 'Guardar',
  });
  if (!fd) return null;
  try {
    const { link } = await api('PUT', '/me/videollamada', { link: fd.get('link') });
    S.me.link_video = link;
    toast(link ? 'Link de videollamada guardado.' : 'Link de videollamada borrado.');
    return link;
  } catch (e) { toast(e.message, true); return null; }
}

async function invitarVideollamada() {
  const link = S.me.link_video || await pedirLinkVideo({ obligatorio: true });
  if (!link) return;
  if (S.nota) $('#d-composer .cm:not(.cm-nota)')?.click();   // la invitación va al cliente, no es una nota
  const ta = $('#c-text'); if (!ta) return;
  const nombre = (S.det.contacto.nombre || '').trim().split(/\s+/)[0];
  const invitacion = `¡Hola${nombre ? ` ${nombre}` : ''}! Te invito a una videollamada para mostrarte todo en vivo 🎥\nEntrá desde este link: ${link}\nAvisame cuando puedas y te espero ahí.`;
  ta.value = ta.value.trim() ? `${ta.value.trim()}\n\n${invitacion}` : invitacion;
  ta.dispatchEvent(new Event('input'));
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  toast('Revisá la invitación y tocá Enviar.');
}

// ---------- Enviar fotos, videos, documentos y audios ----------
const MAX_ARCHIVO = 16 * 1024 * 1024;
const MAX_FOTO = 5 * 1024 * 1024;
const AUDIO_OK = { 'audio/aac': 'audio/aac', 'audio/amr': 'audio/amr', 'audio/mpeg': 'audio/mpeg', 'audio/mp3': 'audio/mpeg', 'audio/mp4': 'audio/mp4', 'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4', 'audio/ogg': 'audio/ogg' };
const pesoTxt = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);

function elegirArchivo() {
  const inp = h('input', { type: 'file', accept: 'image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip' });
  inp.onchange = () => { if (inp.files[0]) prepararArchivo(inp.files[0]); };
  inp.click();
}

// Fotos que WhatsApp no acepta (webp, gif, muy pesadas): se pasan a JPEG
async function aJpeg(file) {
  const img = await createImageBitmap(file);
  let lado = Math.min(2560, Math.max(img.width, img.height));
  for (let i = 0; i < 4; i++) {
    const k = lado / Math.max(img.width, img.height);
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (blob && blob.size <= MAX_FOTO) return new File([blob], (file.name || 'foto').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    lado = Math.round(lado * 0.7);
  }
  return null;
}

async function prepararArchivo(file) {
  if (!S.sel) return;
  const mime = (file.type || '').toLowerCase();
  let tipo = 'document'; let archivo = file;
  try {
    if (mime.startsWith('image/')) {
      if ((mime === 'image/jpeg' || mime === 'image/png') && file.size <= MAX_FOTO) tipo = 'image';
      else { const j = await aJpeg(file).catch(() => null); if (j) { archivo = j; tipo = 'image'; } }
    } else if (mime.startsWith('video/')) {
      if ((mime === 'video/mp4' || mime === 'video/3gpp') && file.size <= MAX_ARCHIVO) tipo = 'video';
    } else if (AUDIO_OK[mime]) {
      tipo = 'audio'; if (AUDIO_OK[mime] !== mime) archivo = new File([file], file.name, { type: AUDIO_OK[mime] });
    }
  } catch { tipo = 'document'; archivo = file; }
  if (archivo.size > MAX_ARCHIVO) { toast(`El archivo pesa ${pesoTxt(archivo.size)}. WhatsApp acepta hasta 16 MB: comprimilo o mandá un link.`, true); return; }
  if (!archivo.size) { toast('El archivo está vacío.', true); return; }

  const url = URL.createObjectURL(archivo);
  const vista = tipo === 'image' ? h('img', { class: 'adj-img', src: url, alt: '' })
    : tipo === 'video' ? h('video', { class: 'adj-img', src: url, controls: true, preload: 'metadata' })
      : tipo === 'audio' ? h('audio', { src: url, controls: true })
        : h('div', { class: 'adj-doc' }, h('span', { class: 'adj-ico' }, '📄'), h('span', null, h('strong', null, archivo.name || 'archivo'), h('span', { class: 'small muted' }, pesoTxt(archivo.size))));
  const nombres = { image: 'foto', video: 'video', audio: 'audio', document: 'documento' };
  const aviso = tipo === 'document' && (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/'))
    ? h('p', { class: 'small muted' }, 'WhatsApp no acepta este formato para mostrarlo en el chat: le llega como archivo para descargar.') : null;
  const fd = await dialogo({
    titulo: `Enviar ${nombres[tipo]} a ${S.det.contacto.nombre || 'el cliente'}`,
    cuerpo: [h('div', { class: 'adj-prev' }, vista), aviso,
      tipo !== 'audio' && h('label', null, 'Mensaje (opcional)', h('textarea', { name: 'texto', rows: 2, maxlength: 1024, placeholder: 'Agregá un texto…' }))],
    ok: 'Enviar',
  });
  URL.revokeObjectURL(url);
  if (!fd) return;
  await subirArchivo({ archivo, tipo, texto: fd.get('texto') || '', nombre: archivo.name });
}

async function subirArchivo({ archivo, tipo, texto, nombre }) {
  const lead = S.sel;
  const tools = $('#c-media'); tools?.classList.add('enviando');
  toast(tipo === 'audio' ? 'Enviando audio…' : 'Enviando archivo…');
  try {
    await api('POST', `/leads/${lead}/archivo`, { archivo, tipo, texto, nombre });
    toast(tipo === 'audio' ? 'Audio enviado.' : 'Archivo enviado.');
    if (S.sel === lead) await abrirLead(lead, { silencioso: true });
    return true;
  } catch (e) { toast(e.message, true); return false; } finally { tools?.classList.remove('enviando'); }
}

// ---------- Grabar audio (MP3, porque WhatsApp no acepta el WebM de Chrome) ----------
const MAX_GRAB = 5 * 60;
async function grabarAudio() {
  if (S.grab) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) { toast('Este navegador no permite grabar audio. Probá con Chrome, Edge o Safari actualizados.', true); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch (e) {
    toast(e.name === 'NotAllowedError' ? 'El navegador no tiene permiso para usar el micrófono. Habilitalo en el candado de la barra de direcciones.' : 'No se encontró un micrófono.', true);
    return;
  }
  const g = { lead: S.sel, stream, t0: Date.now() };
  S.grab = g;
  try {
    g.ctx = new AudioContext();
    await g.ctx.audioWorklet.addModule('grabador-worklet.js');
    g.worker = new Worker('mp3-worker.js');
    g.worker.postMessage({ tipo: 'inicio', rate: g.ctx.sampleRate });
    g.src = g.ctx.createMediaStreamSource(stream);
    g.node = new AudioWorkletNode(g.ctx, 'captura');
    g.node.port.onmessage = (e) => g.worker.postMessage({ tipo: 'datos', datos: e.data }, [e.data.buffer]);
    const mudo = g.ctx.createGain(); mudo.gain.value = 0;
    g.src.connect(g.node).connect(mudo).connect(g.ctx.destination);
    await g.ctx.resume();
  } catch (e) { cortarGrabacion(g); S.grab = null; toast(`No se pudo grabar: ${e.message}`, true); return; }

  const tiempo = h('span', { class: 'rec-t' }, '0:00');
  const fmt = (s) => `${Math.floor(s / 60)}:${pad(s % 60)}`;
  g.timer = setInterval(() => {
    const s = Math.floor((Date.now() - g.t0) / 1000); tiempo.textContent = fmt(s);
    if (s >= MAX_GRAB) detener();
  }, 250);
  const cancelar = () => { cortarGrabacion(g); if (g.url) URL.revokeObjectURL(g.url); S.grab = null; $('#d-composer').dataset.on = ''; renderComposer(true); };
  const detener = intentar(async () => {
    if (g.parado) return; g.parado = true;
    clearInterval(g.timer);
    const seg = (Date.now() - g.t0) / 1000;
    const blob = await terminarGrabacion(g);
    if (seg < 1 || !blob?.size) { toast('El audio quedó muy corto.', true); cancelar(); return; }
    g.blob = blob; g.url = URL.createObjectURL(blob);
    $('#d-composer').replaceChildren(h('div', { class: 'composer rec' },
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: cancelar, title: 'Descartar' }, '🗑 Descartar'),
      h('audio', { src: g.url, controls: true, class: 'rec-prev' }),
      h('button', { class: 'btn btn-primary', type: 'button', id: 'rec-send', onclick: intentar(async (e) => {
        e.target.disabled = true;
        const nombre = `audio-${isoLocal(new Date())}-${pad(new Date().getHours())}${pad(new Date().getMinutes())}.mp3`;
        const ok = await subirArchivo({ archivo: new File([g.blob], nombre, { type: 'audio/mpeg' }), tipo: 'audio', texto: '', nombre });
        if (ok) cancelar(); else e.target.disabled = false;
      }) }, 'Enviar audio')));
  });
  $('#d-composer').replaceChildren(h('div', { class: 'composer rec' },
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: cancelar, title: 'Cancelar' }, '✕ Cancelar'),
    h('span', { class: 'rec-on' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), 'Grabando ', tiempo, h('span', { class: 'small muted' }, ` · máx. ${MAX_GRAB / 60} min`)),
    h('button', { class: 'btn btn-primary', type: 'button', id: 'rec-stop', onclick: detener }, '■ Listo')));
}

function terminarGrabacion(g) {
  return new Promise((resolve) => {
    try { g.src?.disconnect(); } catch { /* ya desconectado */ }
    g.stream.getTracks().forEach((t) => t.stop());
    // Se esperan los últimos bloques que el micrófono ya mandó
    setTimeout(() => {
      g.worker.onmessage = (e) => { if (e.data.tipo === 'listo') { resolve(e.data.blob); g.worker.terminate(); g.worker = null; g.ctx?.close().catch(() => {}); } };
      g.worker.postMessage({ tipo: 'fin' });
    }, 200);
  });
}
function cortarGrabacion(g) {
  clearInterval(g.timer);
  try { g.src?.disconnect(); } catch { /* nada */ }
  g.stream?.getTracks().forEach((t) => t.stop());
  g.worker?.terminate(); g.worker = null;
  g.ctx?.close().catch(() => {});
}

// ---------- Chat del equipo (interno, el cliente no lo ve) ----------
function renderTabs() {
  const n = S.panel === 'equipo' ? 0 : (S.det.lead.equipo_no_leidos || 0);
  const tab = (id, ...kids) => h('button', {
    class: `chat-tab tab-${id}${S.panel === id ? ' active' : ''}`, role: 'tab', 'aria-selected': S.panel === id ? 'true' : 'false',
    'aria-controls': `p-${id}`, onclick: () => cambiarPanel(id),
  }, ...kids);
  $('#d-tabs').replaceChildren(
    tab('cliente', h('span', { class: 'ico ico-chat', 'aria-hidden': 'true' }), 'Cliente'),
    tab('equipo', h('span', { class: 'ico ico-team', 'aria-hidden': 'true' }), 'Equipo interno', n > 0 && h('span', { class: 'count hot' }, String(n))));
  $('#d-tabs').dataset.panel = S.panel;
  $('#p-cliente').hidden = S.panel !== 'cliente';
  $('#p-equipo').hidden = S.panel !== 'equipo';
}

function cambiarPanel(p) {
  if (S.panel === p) return;
  S.panel = p;
  renderTabs();
  if (p === 'equipo') cargarEquipo();
  else { const box = $('#d-msgs'); box.scrollTop = box.scrollHeight; }
}

async function cargarEquipo() {
  const id = S.sel;
  try {
    const lista = await api('GET', `/leads/${id}/equipo`);
    if (id !== S.sel) return;
    const habiaNoLeidos = (S.det.lead.equipo_no_leidos || 0) > 0;
    S.equipo = lista;
    S.det.lead.equipo_no_leidos = 0;
    renderEquipo(); renderTabs();
    if (habiaNoLeidos) cargarLista();
  } catch (e) { toast(e.message, true); }
}

function usarSugerencia(texto) {
  cambiarPanel('cliente');
  const ta = $('#c-text');
  if (!ta) { toast('No podés responder esta consulta.', true); return; }
  if (S.nota) { S.nota = false; renderComposer(true); }
  const t = $('#c-text');
  t.value = texto; t.dispatchEvent(new Event('input')); t.focus();
  toast('Sugerencia copiada: revisala y enviala.');
}

function renderEquipo() {
  const box = $('#e-msgs'); if (!box) return;
  const lista = S.equipo || [];
  const pegado = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (!lista.length) {
    box.replaceChildren(h('div', { class: 'list-empty eq-empty' }, esAdmin()
      ? 'Todavía no hay mensajes. Escribile al vendedor para guiarlo con esta consulta.'
      : 'Todavía no hay mensajes. Si necesitás ayuda con esta consulta, escribile a gerencia.'));
    return;
  }
  const puedoUsar = S.det.lead.estado !== 'cerrado' && puedoEscribir();
  const items = []; let ultimoDia = null;
  for (const m of lista) {
    const dia = new Date(m.created_at).toDateString();
    if (dia !== ultimoDia) { items.push(h('div', { class: 'day-sep' }, diaLargo(m.created_at))); ultimoDia = dia; }
    items.push(h('div', { class: `msg eq ${m.mio ? 'out' : 'in'}${m.sugerencia ? ' sug' : ''}` },
      m.sugerencia && h('div', { class: 'sug-k' }, 'Sugerencia de respuesta'),
      h('div', null, m.cuerpo),
      m.sugerencia && puedoUsar && !(esAdmin() && m.mio) && h('button', { class: 'btn btn-sm btn-primary sug-btn', onclick: () => usarSugerencia(m.cuerpo) }, 'Usar esta respuesta'),
      h('div', { class: 'ft' }, h('span', { class: 'au' }, m.mio ? 'Vos' : `${m.autor}${m.autor_rol === 'admin' ? '' : ' · vendedor'}`), h('span', null, hora(m.created_at)))));
  }
  box.replaceChildren(...items);
  if (pegado || !box.dataset.ok) { box.scrollTop = box.scrollHeight; box.dataset.ok = '1'; }
}

function renderComposerEquipo() {
  const wrap = $('#e-composer');
  const ta = h('textarea', { id: 'e-text', rows: 2, maxlength: 2000,
    placeholder: esAdmin() ? 'Escribile al vendedor… (Enter envía)' : 'Escribile a gerencia… (Enter envía)' });
  const sug = esAdmin() ? h('input', { type: 'checkbox', id: 'e-sug' }) : null;
  const btn = h('button', { class: 'btn btn-primary', id: 'e-send' }, 'Enviar');
  const enviar = intentar(async () => {
    const texto = ta.value.trim(); if (!texto) return;
    btn.disabled = true;
    try {
      const m = await api('POST', `/leads/${S.sel}/equipo`, { texto, sugerencia: !!sug?.checked });
      ta.value = ''; if (sug) sug.checked = false; autosize();
      S.equipo = [...(S.equipo || []).filter((x) => x.id !== m.id), m];
      renderEquipo();
    } finally { btn.disabled = false; ta.focus(); }
  });
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; };
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); enviar(); } });
  btn.addEventListener('click', enviar);
  wrap.replaceChildren(h('div', { class: 'composer composer-eq' },
    sug && h('div', { class: 'cm-modes' }, h('label', { class: 'check sug-check', for: 'e-sug', title: 'El vendedor la puede enviar al cliente con un toque' }, sug, 'Es una sugerencia de respuesta para el cliente')),
    h('div', { class: 'cm-box' }, ta, btn)));
}

// Llega un mensaje del equipo por tiempo real
function alLlegarEquipo(row) {
  if (row.user_id === S.me?.id) return;
  if (row.lead_id === S.sel && S.panel === 'equipo' && !$('[data-panel=bandeja]').hidden) { cargarEquipo(); return; }
  beep();
  const quien = row.sugerencia ? '💡 Gerencia te sugirió una respuesta' : '💬 Nuevo mensaje en el chat del equipo';
  toast(row.lead_id === S.sel ? `${quien}: abrí la pestaña Equipo.` : quien);
}

function renderSide() {
  const d = S.det; const l = d.lead; const c = d.contacto;
  const editable = puedoEditar() && l.estado !== 'cerrado';
  const guardar = (campo) => intentar(async (e) => {
    let valor = e.target.value;
    if (campo === 'producto_id') {
      const cod = valor.split(' · ')[0].trim();
      const p = S.porCodigo.get(cod);
      if (valor && !p) { toast('Elegí un producto de la lista.', true); return; }
      valor = p ? p.id : null;
    }
    await api('PATCH', `/leads/${l.id}`, { [campo]: valor });
    toast('Guardado.');
  });
  const prod = l.producto_id ? S.catalogo.find((p) => p.id === l.producto_id) : null;
  const sel = (campo, opciones, actual) => h('select', { disabled: !editable, onchange: guardar(campo), 'aria-label': campo },
    opciones.map((o) => h('option', { value: o, selected: o === actual }, o)));
  const origenes = S.cfg.origenesTodos.includes(l.origen) ? S.cfg.origenesTodos : [l.origen, ...S.cfg.origenesTodos];

  const etiquetas = {
    creado: (e) => { try { const j = JSON.parse(e.detalle); return `Entró por ${j.origen}${j.producto ? ` · ${j.producto}` : ''}${j.deteccion === 'nombre' ? ' (detectado por texto)' : ''}`; } catch { return 'Entró la consulta'; } },
    asignado: (e) => `Asignado a ${e.usuario} (${e.detalle})`,
    tomado: (e) => `${e.usuario} la tomó`,
    primera_respuesta: (e) => `${e.usuario} respondió (${minTxt(Number(e.detalle))})`,
    liberado_timeout: (e) => (/sigue asignada/.test(e.detalle || '') ? `⏰ ${e.detalle}` : `⏰ ${e.detalle}: volvió a la bolsa`),
    liberado: (e) => `${e.usuario || 'Sistema'} la liberó${e.detalle ? ` — ${e.detalle}` : ''}`,
    alerta_gerencia: (e) => `🚨 Alerta a gerencia: ${e.detalle}`,
    reasignado: (e) => `${e.usuario} la reasignó ${e.detalle}`,
    etapa: (e) => `${e.usuario}: etapa «${e.detalle}»`,
    producto: (e) => `${e.usuario}: producto ${e.detalle}`,
    vendido: (e) => `🎉 ${e.usuario} cerró la venta (${e.detalle})`,
    perdido: (e) => `${e.usuario} la marcó como perdida`,
    reabierto: (e) => `${e.usuario} la reabrió`,
    respuesta_celular: () => 'Respondida desde la app del celular',
    cliente_asignado: (e) => (e.detalle === 'sin vendedor fijo' ? `${e.usuario} le quitó el vendedor fijo al cliente` : `${e.usuario} asignó el cliente ${e.detalle}`),
    chat_guardado: (e) => `${e.usuario} guardó una copia del chat`,
  };

  const ubic = [c.localidad, c.provincia].filter(Boolean).join(', ');
  const editando = (k) => S.editCard === k;
  const lapiz = (k) => editable && h('button', { class: 'btn icon-btn btn-ghost card-edit', type: 'button',
    title: editando(k) ? 'Listo' : 'Editar', 'aria-label': editando(k) ? 'Terminar de editar' : 'Editar',
    onclick: () => { const cerrar = editando(k); S.editCard = cerrar ? null : k; renderSide(); if (cerrar) abrirLead(S.sel, { silencioso: true }); } },
  h('span', { class: `ico ${editando(k) ? 'ico-check' : 'ico-pencil'}`, 'aria-hidden': 'true' }));
  const cab = (ico, titulo, k) => h('div', { class: 'card-h' }, h('span', { class: `ico ${ico}`, 'aria-hidden': 'true' }), h('h4', null, titulo), k && lapiz(k));
  const fila = (k, v) => [h('dt', null, k), h('dd', null, v)];

  const consulta = h('section', { class: 'sc sc-consulta' },
    cab('ico-boat', 'Consulta', 'consulta'),
    editando('consulta') ? [
      h('label', null, 'Embarcación / producto', h('input', { list: 'dl-productos', value: prod ? `${prod.codigo} · ${prod.nombre}` : '', placeholder: 'Escribí para buscar', onchange: guardar('producto_id') })),
      h('label', null, 'Origen', sel('origen', origenes, l.origen)),
    ] : [
      h('p', { class: 'sc-big' }, prod ? prod.nombre : (l.producto || 'Sin identificar')),
      prod && h('p', { class: 'small muted' }, `Código ${prod.codigo}`),
    ],
    h('label', { class: 'etapa' }, 'Etapa', sel('etapa', S.cfg.etapas, l.etapa)),
    !editando('consulta') && h('dl', { class: 'kv' }, fila('Origen', l.origen),
      l.linea ? fila('Línea', [l.linea, (() => { const x = (S.cfg.lineas || []).find((y) => y.id === l.linea_id); return x?.telefono ? h('span', { class: 'small muted' }, ` · ${telLinea(x.telefono)}`) : null; })()]) : null),
    l.referral && h('p', { class: 'small muted' }, `${l.referral.source_type === 'ad' ? 'Anuncio' : 'Publicación'}: ${l.referral.headline || l.referral.source_id || ''} `,
      /^https:\/\//.test(l.referral.source_url || '') && h('a', { href: l.referral.source_url, target: '_blank', rel: 'noopener noreferrer' }, 'ver')));

  const vendedorFijo = esAdmin()
    ? h('label', { class: 'vf' }, 'Vendedor fijo',
      h('select', { onchange: intentar(async (e) => {
        const r = await api('POST', `/contactos/${c.id}/asignar`, { user_id: e.target.value || null });
        toast(r.vendedor_fijo ? `Cliente asignado a ${r.vendedor_fijo_nombre}${r.consulta_reasignada ? '; la consulta abierta pasó a su bandeja' : ''}.` : 'El cliente ya no tiene vendedor fijo.');
        abrirLead(S.sel); cargarLista();
      }), title: 'Todas las consultas de este cliente le llegan directo a ese vendedor' },
      h('option', { value: '' }, 'Ninguno'),
      S.cfg.usuarios.filter((u) => u.activo !== false).map((u) => h('option', { value: u.id, selected: u.id === c.vendedor_fijo }, `${u.nombre}${u.rol === 'admin' ? ' (gerencia)' : ''}`))))
    : null;
  const cliente = h('section', { class: 'sc sc-cliente' },
    cab('ico-user', 'Cliente', 'cliente'),
    editando('cliente') ? [
      h('label', null, 'Nombre', h('input', { value: c.nombre || '', onchange: guardar('nombre') })),
      h('label', null, 'Localidad', h('input', { value: c.localidad || '', onchange: guardar('localidad') })),
      h('label', null, 'Provincia', h('input', { value: c.provincia || '', onchange: guardar('provincia') })),
      h('p', { class: 'small muted' }, 'Se completan solos por la característica del teléfono. Corregilos si el cliente está en otro lugar.'),
    ] : h('dl', { class: 'kv' },
      fila('Ubicación', ubic || '—'),
      fila('Titular', c.titular_nombre || '—'),
      fila('Cliente desde', fecha(c.created_at)),
      !esAdmin() && c.vendedor_fijo_nombre ? fila('Vendedor fijo', c.vendedor_fijo_nombre) : null,
      c.vendido ? fila('Compró', 'Sí') : null),
    vendedorFijo);

  const anteriores = d.historial.length ? h('details', { class: 'sc sc-hist' },
    h('summary', { class: 'card-h' }, h('span', { class: 'ico ico-stack', 'aria-hidden': 'true' }), h('h4', null, `Consultas anteriores (${d.historial.length})`), h('span', { class: 'ico ico-chev', 'aria-hidden': 'true' })),
    h('ul', { class: 'timeline' }, d.historial.map((x) => h('li', null,
      h('time', null, fecha(x.created_at)),
      h('a', { href: `#lead/${x.id}` }, `${x.producto || 'Sin producto'} · ${x.vendedor || 'sin asignar'}`),
      x.resultado ? ` — ${x.resultado}${x.monto_usd ? ` ${usd(x.monto_usd)}` : ''}` : '')))) : null;
  const historial = h('details', { class: 'sc sc-hist' },
    h('summary', { class: 'card-h' }, h('span', { class: 'ico ico-history', 'aria-hidden': 'true' }), h('h4', null, `Historial (${d.eventos.length})`), h('span', { class: 'ico ico-chev', 'aria-hidden': 'true' })),
    h('ul', { class: 'timeline' }, d.eventos.map((e) => h('li', null,
      h('time', null, `${fecha(e.created_at)} ${hora(e.created_at)}`),
      (etiquetas[e.tipo] || ((x) => x.tipo))(e)))));

  $('#d-side').replaceChildren(
    h('div', { class: 'side-top' }, h('strong', null, 'Datos'), h('button', { class: 'btn icon-btn btn-ghost', type: 'button', onclick: () => abrirFicha(false), 'aria-label': 'Cerrar datos' }, h('span', { class: 'ico ico-x', 'aria-hidden': 'true' }))),
    ...[consulta, cliente, anteriores, historial].filter(Boolean));
}

async function marcarVenta() {
  const fd = await dialogo({
    titulo: '🎉 Registrar venta',
    cuerpo: [h('label', null, 'Monto de la venta (USD)', h('input', { name: 'monto', type: 'number', min: 1, step: 1, required: true, inputmode: 'numeric' }))],
    ok: 'Registrar venta',
  });
  if (!fd) return;
  try { await api('POST', `/leads/${S.sel}/cerrar`, { resultado: 'vendido', monto: Number(fd.get('monto')) }); toast('¡Venta registrada!'); abrirLead(S.sel); }
  catch (e) { toast(e.message, true); }
}
async function marcarPerdido() {
  const fd = await dialogo({
    titulo: 'Marcar como perdida',
    cuerpo: [h('label', null, 'Motivo (queda como nota interna)', h('input', { name: 'motivo', placeholder: 'Ej: compró en otro lado, sin presupuesto…' }))],
    ok: 'Marcar perdida', peligro: true,
  });
  if (!fd) return;
  try {
    const motivo = String(fd.get('motivo') || '').trim();
    if (motivo) await api('POST', `/leads/${S.sel}/notas`, { texto: `Perdida: ${motivo}` });
    await api('POST', `/leads/${S.sel}/cerrar`, { resultado: 'perdido' });
    abrirLead(S.sel);
  } catch (e) { toast(e.message, true); }
}
async function liberarLead() {
  const fd = repartoGerencia()
    ? await dialogo({ titulo: '¿Devolver a gerencia?', cuerpo: [h('p', { class: 'muted' }, 'La consulta vuelve a "Sin asignar" y gerencia decide a quién se la pasa.')], ok: 'Devolver', peligro: true })
    : await dialogo({ titulo: '¿Devolver a la bolsa?', cuerpo: [h('p', { class: 'muted' }, 'La consulta vuelve a "Sin tomar" y les llega aviso a los demás vendedores.')], ok: 'Liberar', peligro: true });
  if (!fd) return;
  try { await api('POST', `/leads/${S.sel}/liberar`); toast('Liberada.'); location.hash = 'bandeja'; } catch (e) { toast(e.message, true); }
}
// ---------- Guardar la conversación (texto o PDF) ----------
const TIPOS_MEDIA = { image: '[foto]', audio: '[audio]', video: '[video]', document: '[documento]', sticker: '[sticker]', location: '[ubicación]' };
function lineasChat(x) {
  return x.mensajes.map((m) => {
    const quien = m.direccion === 'in' ? x.cliente : m.direccion === 'nota' ? `Nota interna (${m.autor || 'equipo'})` : (m.autor || 'Náutica Aire Libre');
    const txt = [TIPOS_MEDIA[m.tipo], m.cuerpo].filter(Boolean).join(' ');
    return { fecha: new Date(m.created_at), quien, txt, dir: m.direccion };
  });
}
const nombreArchivo = (x, ext) => `chat-${String(x.cliente).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || x.lead_id}-${isoLocal(new Date())}.${ext}`;

async function guardarChat() {
  const fd = await dialogo({
    titulo: 'Guardar chat',
    cuerpo: [
      h('p', { class: 'muted' }, 'Se descarga la conversación completa con este cliente, incluidas las notas internas.'),
      h('label', { class: 'check' }, h('input', { type: 'radio', name: 'f', value: 'pdf', checked: true }), 'PDF (para imprimir o archivar)'),
      h('label', { class: 'check' }, h('input', { type: 'radio', name: 'f', value: 'txt' }), 'Texto (.txt, formato WhatsApp)'),
    ],
    ok: 'Guardar',
  });
  if (!fd) return;
  try {
    const x = await api('GET', `/leads/${S.sel}/exportar`);
    const lineas = lineasChat(x);
    if (fd.get('f') === 'txt') {
      const cab = [`Conversación con ${x.cliente}${x.telefono ? ` (${x.telefono})` : ''}`, x.producto && `Embarcación: ${x.producto}`, `Origen: ${x.origen}`, x.vendedor && `Vendedor: ${x.vendedor}`,
        `Guardado por ${x.generado_por} el ${fechaHora(x.generado)}`, ''].filter((v) => v !== null && v !== undefined && v !== false);
      const cuerpo = lineas.map((m) => `[${fechaHora(m.fecha)}] ${m.quien}: ${m.txt}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff' + [...cab, ...cuerpo].join('\r\n')], { type: 'text/plain;charset=utf-8' }));
      a.download = nombreArchivo(x, 'txt'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Chat descargado.');
    } else {
      imprimirChat(x, lineas);
    }
  } catch (e) { toast(e.message, true); }
}

function imprimirChat(x, lineas) {
  let zona = $('#print-area');
  if (!zona) { zona = h('div', { id: 'print-area' }); document.body.append(zona); }
  let dia = null; const items = [];
  for (const m of lineas) {
    const d = m.fecha.toDateString();
    if (d !== dia) { items.push(h('div', { class: 'pr-dia' }, fechaLarga(m.fecha.getTime()))); dia = d; }
    items.push(h('div', { class: `pr-msg pr-${m.dir}` }, h('div', { class: 'pr-q' }, m.quien, h('span', null, hora(m.fecha.getTime()))), h('div', null, m.txt)));
  }
  zona.replaceChildren(
    h('div', { class: 'pr-head' },
      h('div', null, h('div', { class: 'pr-k' }, 'NÁUTICA AIRE LIBRE · CONVERSACIÓN'), h('h1', null, x.cliente)),
      h('dl', null,
        x.telefono ? [h('dt', null, 'Teléfono'), h('dd', null, x.telefono)] : null,
        x.ubicacion ? [h('dt', null, 'Ubicación'), h('dd', null, x.ubicacion)] : null,
        x.producto ? [h('dt', null, 'Embarcación'), h('dd', null, x.producto)] : null,
        h('dt', null, 'Origen'), h('dd', null, x.origen),
        x.vendedor ? [h('dt', null, 'Vendedor'), h('dd', null, x.vendedor)] : null,
        h('dt', null, 'Guardado'), h('dd', null, `${fechaHora(x.generado)} por ${x.generado_por}`))),
    ...items);
  document.title = nombreArchivo(x, 'pdf').replace(/\.pdf$/, '');
  const fin = () => { document.title = 'Náutica · Leads'; zona.replaceChildren(); window.removeEventListener('afterprint', fin); };
  window.addEventListener('afterprint', fin);
  window.print();
}

async function reasignarLead() {
  const fd = await dialogo({
    titulo: 'Asignar consulta',
    cuerpo: [h('label', null, 'Asignar a', h('select', { name: 'user' }, S.cfg.usuarios.map((u) => h('option', { value: u.id, selected: u.id === S.det.lead.asignado_a }, `${u.nombre}${u.rol === 'admin' ? ' (gerencia)' : ''}`)))),
      repartoGerencia() && h('p', { class: 'small muted' }, 'El cliente queda con este vendedor: si vuelve a escribir, le llega directo a él.')].filter(Boolean),
    ok: 'Asignar',
  });
  if (!fd) return;
  try { await api('POST', `/leads/${S.sel}/reasignar`, { user_id: fd.get('user') }); toast('Asignada.'); abrirLead(S.sel); cargarLista(); } catch (e) { toast(e.message, true); }
}

// ---------- Métricas ----------
const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function preset(p) {
  const hoy = new Date(); let desde = new Date(hoy); let hasta = new Date(hoy);
  if (p === '7d') desde.setDate(hoy.getDate() - 6);
  if (p === 'mes') desde = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  if (p === 'mesant') { desde = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1); hasta = new Date(hoy.getFullYear(), hoy.getMonth(), 0); }
  $('#m-desde').value = isoLocal(desde); $('#m-hasta').value = isoLocal(hasta);
  for (const b of $$('#presets button')) b.classList.toggle('active', b.dataset.p === p);
  cargarMetricas();
}
let metricasListas = false;
function iniciarMetricas() {
  if (!metricasListas) {
    metricasListas = true;
    $$('#presets button').forEach((b) => b.addEventListener('click', () => preset(b.dataset.p)));
    for (const id of ['#m-desde', '#m-hasta']) $(id).addEventListener('change', () => { $$('#presets button').forEach((b) => b.classList.remove('active')); cargarMetricas(); });
    preset('mes');
  } else cargarMetricas();
}

const cargarMetricas = intentar(async () => {
  const qs = `desde=${$('#m-desde').value}&hasta=${$('#m-hasta').value}`;
  $('#m-export').onclick = intentar(async (e) => { e.preventDefault(); await window.backend.exportarCSV($('#m-desde').value, $('#m-hasta').value); });
  const m = await api('GET', `/metricas?${qs}`);
  const t = m.totales;
  const kpi = (lbl, val, sub) => h('div', { class: 'kpi' }, h('div', { class: 'lbl' }, lbl), h('div', { class: 'val' }, val), sub && h('div', { class: 'sub' }, sub));
  $('#m-body').replaceChildren(
    h('div', { class: 'kpis' },
      kpi('Consultas', t.leads, `${t.sin_atender_ahora} sin tomar ahora`),
      kpi('Atendidas', t.atendidos, t.leads ? `${pct(t.atendidos / t.leads)} del total` : null),
      kpi('1ª respuesta (mediana)', minTxt(t.respuesta_mediana_min), `promedio ${minTxt(t.respuesta_promedio_min)}`),
      kpi('Ventas', t.vendidos, usd(t.monto_usd)),
      kpi('Conversión', pct(t.conversion), `${t.perdidos} perdidas`),
      kpi('Sin respuesta a tiempo', t.timeouts, `${t.alertas_gerencia} alerta${t.alertas_gerencia === 1 ? '' : 's'} a gerencia`)),
    h('div', { class: 'card' },
      h('h3', null, 'Por vendedor'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Vendedor', 'Consultas', 'Respondió', '1ª resp. (mediana)', 'Se le vencieron', 'Abiertas', 'Ventas', 'Monto', 'Conversión'].map((x) => h('th', null, x)))),
        h('tbody', null, m.porVendedor.map((v) => h('tr', null,
          h('td', null, v.nombre), h('td', null, v.leads), h('td', null, v.respondidos), h('td', null, minTxt(v.respuesta_mediana_min)),
          h('td', null, v.timeouts), h('td', null, v.abiertos), h('td', null, v.vendidos), h('td', null, usd(v.monto_usd)), h('td', null, pct(v.conversion)))))))),
    (m.porLinea || []).length > 1 ? h('div', { class: 'card' },
      h('h3', null, 'Por línea'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Línea', 'Consultas', 'Atendidas', '1ª resp. (mediana)', 'Ventas', 'Monto'].map((x) => h('th', null, x)))),
        h('tbody', null, m.porLinea.map((v) => h('tr', null,
          h('td', null, v.nombre), h('td', null, v.leads), h('td', null, v.atendidos), h('td', null, minTxt(v.respuesta_mediana_min)),
          h('td', null, v.vendidos), h('td', null, usd(v.monto_usd)))))))) : '',   // '' y no null: replaceChildren escribiría «null»
    h('div', { class: 'card' }, h('h3', null, 'Consultas por día'), columnas(m.porDia)),
    h('div', { class: 'grid-2' },
      h('div', { class: 'card' }, h('h3', null, 'Por origen'), barras(m.porOrigen)),
      h('div', { class: 'card' }, h('h3', null, 'Embarcaciones más consultadas'), barras(m.porProducto))),
    h('div', { class: 'grid-2' },
      h('div', { class: 'card' }, h('h3', null, 'Por provincia'), barras(m.porProvincia || [])),
      h('div', { class: 'card' }, h('h3', null, 'Localidades con más consultas'), barras(m.porLocalidad || []))),
  );
});

const tip = $('#tooltip');
function mostrarTip(e, texto) { tip.textContent = texto; tip.hidden = false; tip.style.left = `${Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)}px`; tip.style.top = `${e.clientY - 34}px`; }
const ocultarTip = () => { tip.hidden = true; };

function barras(rows) {
  if (!rows.length) return h('p', { class: 'muted' }, 'Sin datos en este período.');
  const max = Math.max(...rows.map((r) => r.leads), 1);
  return h('div', null,
    h('div', { class: 'hbars' }, rows.map((r) => h('div', {
      class: 'hbar',
      onmousemove: (e) => mostrarTip(e, `${r.nombre}: ${r.leads} consultas · ${r.vendidos} ventas${r.monto_usd ? ` · ${usd(r.monto_usd)}` : ''}`),
      onmouseleave: ocultarTip,
    },
    h('span', { class: 'nm', title: r.nombre }, r.nombre),
    h('span', { class: 'track' }, h('span', { class: 'fill', style: `width:${(r.leads / max) * 100}%` })),
    h('span', { class: 'v' }, r.leads)))),
    tablaDatos(['Nombre', 'Consultas', 'Ventas', 'Monto'], rows.map((r) => [r.nombre, r.leads, r.vendidos, usd(r.monto_usd)])));
}

function tablaDatos(head, rows) {
  return h('details', { class: 'tabla-datos' }, h('summary', null, 'Ver como tabla'),
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))),
      h('tbody', null, rows.map((r) => h('tr', null, r.map((x) => h('td', null, x)))))));
}

function columnas(dias) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const W = Math.max(320, ($('#m-body').clientWidth || 900) - 34); const H = 190; const top = 10; const bottom = 24; const left = 28;
  const max = Math.max(...dias.map((d) => d.leads), 1);
  const paso = Math.max(1, Math.ceil(max / 4));
  const ymax = paso * Math.ceil(max / paso);
  const ancho = (W - left) / Math.max(dias.length, 1);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Consultas por día' });
  for (let v = 0; v <= ymax; v += paso) {
    const y = top + (H - top - bottom) * (1 - v / ymax);
    svg.append(s('line', { x1: left, x2: W, y1: y, y2: y, class: 'axis', 'stroke-width': v === 0 ? 1 : 0.5 }));
    const tx = s('text', { x: left - 6, y: y + 4, 'text-anchor': 'end' }); tx.textContent = v; svg.append(tx);
  }
  const cada = Math.ceil(dias.length / 10);
  dias.forEach((d, i) => {
    const x = left + i * ancho;
    const alto = (H - top - bottom) * (d.leads / ymax);
    const g = s('g', {});
    // barra fina centrada, extremo de datos redondeado (4px) y anclada a la base
    const bw = Math.max(2, Math.min(ancho * 0.6, 28));
    const bx = x + (ancho - bw) / 2; const by = H - bottom - alto; const r = Math.min(4, bw / 2, alto);
    const bar = s('path', { class: 'bar', d: d.leads ? `M${bx},${H - bottom}V${by + r}Q${bx},${by} ${bx + r},${by}H${bx + bw - r}Q${bx + bw},${by} ${bx + bw},${by + r}V${H - bottom}Z` : '' });
    const hit = s('rect', { x, y: top, width: ancho, height: H - top - bottom, class: 'hit' });
    const [yy, mm, dd] = d.fecha.split('-');
    hit.addEventListener('mousemove', (e) => mostrarTip(e, `${dd}/${mm}: ${d.leads} consulta${d.leads === 1 ? '' : 's'}`));
    hit.addEventListener('mouseleave', ocultarTip);
    g.append(bar, hit); svg.append(g);
    if (i % cada === 0) { const tx = s('text', { x: x + ancho / 2, y: H - 6, 'text-anchor': 'middle' }); tx.textContent = `${dd}/${mm}`; svg.append(tx); }
    void yy;
  });
  return h('div', { class: 'cols' }, svg, tablaDatos(['Día', 'Consultas'], dias.map((d) => [d.fecha.split('-').reverse().join('/'), d.leads])));
}

// ---------- Links ----------
let linksListos = false;
function iniciarLinks() {
  if (linksListos) return;
  linksListos = true;
  $('#l-numero').value = S.cfg.waNumber || '';
  $('#l-origen').replaceChildren(h('option', { value: '' }, '— Sin especificar —'), ...S.cfg.origenes.map((o) => h('option', { value: o.codigo }, o.nombre)));
  $('#f-link').addEventListener('submit', intentar(async (e) => {
    e.preventDefault();
    const val = $('#l-prod').value.trim();
    const cod = val ? val.split(' · ')[0].trim() : '';
    if (val && !S.porCodigo.has(cod)) { toast('Elegí un producto de la lista (o dejalo vacío).', true); return; }
    const r = await api('GET', `/links?numero=${encodeURIComponent($('#l-numero').value)}&codigo=${encodeURIComponent(cod)}&origen=${encodeURIComponent($('#l-origen').value)}`);
    const qr = h('div', { class: 'qr' });
    // SVG generado por nuestro servidor (librería qrcode) a partir de la URL
    qr.innerHTML = r.qr;
    const descargar = () => {
      const blob = new Blob([r.qr], { type: 'image/svg+xml' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `qr-${cod || 'consulta'}-${$('#l-origen').value || 'general'}.svg` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $('#l-result').replaceChildren(h('div', { class: 'card link-out' },
      h('div', { class: 'row', style: 'display:grid;gap:.6rem' },
        h('div', null, h('b', null, 'Mensaje que le aparece escrito al cliente:'), h('p', null, r.texto)),
        h('code', null, r.url),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => { await navigator.clipboard.writeText(r.url); toast('Link copiado.'); } }, 'Copiar link'),
          h('a', { class: 'btn', href: r.url, target: '_blank', rel: 'noopener' }, 'Probar'),
          h('button', { class: 'btn', type: 'button', onclick: descargar }, 'Descargar QR')),
        h('p', { class: 'small muted' }, 'El código "(ref …)" al final es lo que le permite al sistema saber la embarcación y el origen. Si el cliente lo borra, igual intenta reconocer la embarcación por el nombre.')),
      qr));
  }));
}

// ---------- Configuración ----------
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const cargarConfig = intentar(async () => {
  const [{ settings: st, demo, webhook }, { usuarios }] = await Promise.all([api('GET', '/admin/config'), api('GET', '/admin/usuarios')]);
  const vendedores = usuarios.filter((u) => u.activo);
  const guardar = (payload) => intentar(async () => { await api('PUT', '/admin/config', payload()); toast('Configuración guardada.'); cargarConfig(); });

  // Reglas
  const fMin = h('input', { type: 'number', min: 1, max: 240, value: st.minutos_respuesta });
  const fDias = h('input', { type: 'number', min: 1, max: 365, value: st.dias_titular });
  const fHorAct = h('input', { type: 'checkbox', checked: st.horario.activo });
  const fDesde = h('input', { type: 'time', value: st.horario.desde });
  const fHasta = h('input', { type: 'time', value: st.horario.hasta });
  const fDiasChk = DIAS.map((d, i) => h('input', { type: 'checkbox', value: i, checked: st.horario.dias.includes(i) }));

  // Zonas
  const fZonAct = h('input', { type: 'checkbox', checked: st.zonas.activo });
  const zonasBox = h('div', { style: 'display:grid;gap:.5rem' });
  const filaZona = (z = { nombre: '', prefijos: [], titular: '' }) => {
    const row = h('div', { class: 'zona-row' },
      h('label', null, 'Zona', h('input', { class: 'z-nom', value: z.nombre })),
      h('label', null, 'Prefijos (sin 0 ni 15)', h('input', { class: 'z-pre', value: (z.prefijos || []).join(', '), placeholder: '376, 3755' })),
      h('label', null, 'Titular', h('select', { class: 'z-tit' }, h('option', { value: '' }, '—'), vendedores.map((u) => h('option', { value: u.nombre, selected: u.nombre === z.titular }, u.nombre)))),
      h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: () => row.remove() }, 'Quitar'));
    zonasBox.append(row);
  };
  st.zonas.lista.forEach(filaZona);

  // Mensajes
  const fBienAct = h('input', { type: 'checkbox', checked: st.bienvenida.activo });
  const fBienTxt = h('textarea', { rows: 2 }, st.bienvenida.texto);
  const fPlNom = h('input', { value: st.plantilla.nombre, placeholder: 'seguimiento_consulta' });
  const fPlIdi = h('input', { value: st.plantilla.idioma });
  const fPlNomb = h('input', { type: 'checkbox', checked: st.plantilla.usa_nombre });
  const fPlTxt = h('input', { value: st.plantilla.texto, placeholder: 'Texto de referencia para el historial' });

  const secciones = [
    h('div', { class: `card ${demo ? 'banner-warn' : ''}` },
      h('h3', null, demo ? '⚠ Modo demo: WhatsApp no está conectado' : '✅ WhatsApp conectado'),
      h('p', { class: 'small' }, demo
        ? 'Los mensajes salientes se guardan pero no se envían. Cargá WA_TOKEN y WA_PHONE_NUMBER_ID en el servidor para conectar. Mientras tanto podés probar con el simulador de abajo.'
        : 'Los mensajes se envían por la API oficial de WhatsApp.'),
      h('p', { class: 'small' }, 'URL del webhook para Meta: ', h('code', null, webhook))),

    tarjetaReparto(),

    h('div', { class: 'card' }, h('h3', null, 'Reglas de asignación'),
      h('div', { class: 'form-grid' },
        h('label', null, 'Minutos para la primera respuesta', fMin),
        h('label', null, 'Días que el cliente queda con su vendedor sin actividad', fDias),
        h('label', { class: 'check full' }, fHorAct, 'El reloj solo corre en horario de atención'),
        h('label', null, 'Desde', fDesde), h('label', null, 'Hasta', fHasta),
        h('div', { class: 'dias full' }, fDiasChk.map((c, i) => h('label', { class: 'check' }, c, DIAS[i]))),
        h('div', { class: 'full' }, h('button', { class: 'btn btn-primary', onclick: guardar(() => ({
          minutos_respuesta: Number(fMin.value), dias_titular: Number(fDias.value),
          horario: { activo: fHorAct.checked, desde: fDesde.value, hasta: fHasta.value, dias: fDiasChk.filter((c) => c.checked).map((c) => Number(c.value)) },
        })) }, 'Guardar reglas')))),

    tarjetaLineas(),

    h('div', { class: 'card' }, h('h3', null, 'Privacidad de los clientes'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.ocultar_telefono !== false, onchange: intentar(async (e) => {
        await api('PUT', '/admin/privacidad', { ocultar_telefono: e.target.checked });
        toast(e.target.checked ? 'Los vendedores ya no ven los números de los clientes.' : 'Los vendedores vuelven a ver los números.');
      }) }), 'Ocultar el número de teléfono de los clientes a los vendedores'),
      h('p', { class: 'small muted' }, 'Los vendedores ven solo el nombre con el que el cliente figura en WhatsApp y no pueden buscar por número. Gerencia y administración siempre ven el número.')),

    h('div', { class: 'card' }, h('h3', null, 'Zonas por código de área'),
      h('p', { class: 'small muted' }, repartoGerencia()
        ? 'Con "Solo gerencia asigna" las zonas no se usan. Quedan guardadas por si vuelven al reparto automático.'
        : 'Si el número del cliente empieza con alguno de estos prefijos, la consulta va directo al titular de la zona (con el mismo reloj: si no responde, vuelve a la bolsa). Desactivalo si quieren que todo sea "el primero que contesta".'),
      h('label', { class: 'check' }, fZonAct, 'Usar zonas'),
      zonasBox,
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => filaZona() }, '+ Agregar zona'),
        h('button', { class: 'btn btn-primary', onclick: guardar(() => ({
          zonas: { activo: fZonAct.checked, lista: $$('.zona-row', zonasBox).map((r) => ({ nombre: $('.z-nom', r).value, prefijos: $('.z-pre', r).value, titular: $('.z-tit', r).value })) },
        })) }, 'Guardar zonas'))),

    h('div', { class: 'card' }, h('h3', null, 'Mensajes automáticos'),
      h('div', { class: 'form-grid' },
        h('label', { class: 'check full' }, fBienAct, 'Responder automáticamente cuando entra una consulta nueva'),
        h('label', { class: 'full' }, 'Texto de bienvenida', fBienTxt),
        h('p', { class: 'small muted full' }, 'La respuesta automática no cuenta como "atendida": el reloj de los vendedores sigue corriendo.'),
        h('label', null, 'Plantilla de seguimiento (nombre en Meta)', fPlNom),
        h('label', null, 'Idioma', fPlIdi),
        h('label', { class: 'check' }, fPlNomb, 'La plantilla usa {{1}} = nombre del cliente'),
        h('label', null, 'Texto (solo para el historial)', fPlTxt),
        h('div', { class: 'full' }, h('button', { class: 'btn btn-primary', onclick: guardar(() => ({
          bienvenida: { activo: fBienAct.checked, texto: fBienTxt.value },
          plantilla: { nombre: fPlNom.value, idioma: fPlIdi.value, usa_nombre: fPlNomb.checked, texto: fPlTxt.value },
        })) }, 'Guardar mensajes')))),

    h('div', { class: 'card' }, h('h3', null, 'Usuarios'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Nombre', 'Usuario', 'WhatsApp', 'Rol', 'Recibe consultas', 'Activo', 'Link de videollamada', ''].map((x) => h('th', null, x)))),
        h('tbody', null, usuarios.map((u) => {
          const patch = (campo) => intentar(async (e) => { await api('PATCH', `/admin/usuarios/${u.id}`, { [campo]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }); toast('Guardado.'); cargarConfig(); });
          return h('tr', null,
            h('td', null, h('input', { class: 'in-nombre', value: u.nombre, maxlength: 40, required: true, 'aria-label': 'Nombre', onchange: patch('nombre') })),
            h('td', null, u.usuario),
            h('td', null, h('input', { class: 'in-tel', value: u.telefono ? telLindo(u.telefono) : '', placeholder: '3764 123456', inputmode: 'tel', 'aria-label': `WhatsApp de ${u.nombre}`, onchange: intentar(async (e) => {
              const { telefono } = await api('PUT', `/admin/usuarios/${u.id}/telefono`, { telefono: e.target.value });
              u.telefono = telefono; e.target.value = telefono ? telLindo(telefono) : ''; toast('WhatsApp guardado.');
            }) })),
            h('td', null, h('select', { class: 'in-rol', onchange: patch('rol') }, h('option', { value: 'vendedor', selected: u.rol === 'vendedor' }, 'Vendedor'), h('option', { value: 'admin', selected: u.rol === 'admin' }, 'Gerencia/Admin'))),
            h('td', null, h('input', { type: 'checkbox', checked: u.recibe_leads, onchange: patch('recibe_leads') })),
            h('td', null, h('input', { type: 'checkbox', checked: u.activo, onchange: patch('activo') })),
            h('td', null, h('input', { type: 'text', inputmode: 'url', class: 'in-video', value: u.link_video || '', placeholder: 'https://meet.google.com/…', 'aria-label': `Link de videollamada de ${u.nombre}`, onchange: intentar(async (e) => {
              const { link } = await api('PUT', `/admin/usuarios/${u.id}/videollamada`, { link: e.target.value });
              e.target.value = link || ''; if (u.id === S.me.id) S.me.link_video = link;
              toast(link ? `Link de ${u.nombre} guardado.` : `Link de ${u.nombre} borrado.`);
            }) })),
            h('td', null, h('button', { class: 'btn btn-sm', onclick: intentar(async () => {
              const ok = await dialogo({ titulo: `¿Resetear la clave de ${u.nombre}?`, cuerpo: [h('p', { class: 'muted' }, 'Se genera una clave temporal y tendrá que cambiarla al ingresar.')], ok: 'Resetear' });
              if (!ok) return;
              const { clave } = await api('POST', `/admin/usuarios/${u.id}/reset-clave`);
              await mostrarAcceso(u, clave);
            }) }, 'Resetear clave')));
        })))),
      h('form', { class: 'row', style: 'margin-top:.8rem', onsubmit: intentar(async (e) => {
        e.preventDefault(); const fd = new FormData(e.target);
        const nuevo = { nombre: String(fd.get('nombre')).trim(), usuario: String(fd.get('usuario')).trim().toLowerCase(), telefono: null };
        const { clave, id } = await api('POST', '/admin/usuarios', { nombre: nuevo.nombre, usuario: nuevo.usuario, rol: fd.get('rol') });
        if (id && String(fd.get('telefono') || '').trim()) {
          try { nuevo.telefono = (await api('PUT', `/admin/usuarios/${id}/telefono`, { telefono: fd.get('telefono') })).telefono; } catch (err) { toast(err.message, true); }
        }
        await mostrarAcceso(nuevo, clave, true);
        cargarConfig();
      }) },
      h('input', { name: 'nombre', placeholder: 'Nombre', required: true, style: 'max-width:180px' }),
      h('input', { name: 'usuario', placeholder: 'usuario', required: true, pattern: '[a-z0-9._\\-]{3,30}', style: 'max-width:160px' }),
      h('input', { name: 'telefono', placeholder: 'WhatsApp (opcional)', inputmode: 'tel', style: 'max-width:170px' }),
      h('select', { name: 'rol', style: 'max-width:170px' }, h('option', { value: 'vendedor' }, 'Vendedor'), h('option', { value: 'admin' }, 'Gerencia/Admin')),
      h('button', { class: 'btn' }, '+ Agregar usuario'))),
  ];

  if (S.cfg.demoMode) {
    secciones.unshift(h('div', { class: 'card' }, h('h3', null, 'Demostración'),
      h('p', { class: 'small muted' }, 'Vuelve todo a los datos de ejemplo iniciales. Borra lo que se haya probado.'),
      h('button', { class: 'btn btn-danger', onclick: intentar(async () => {
        const ok = await dialogo({ titulo: '¿Reiniciar la demostración?', cuerpo: [h('p', { class: 'muted' }, 'Se borran todas las consultas y se cargan de nuevo los datos de ejemplo.')], ok: 'Reiniciar', peligro: true });
        if (!ok) return;
        await api('POST', '/admin/demo/reset');
        toast('Demostración reiniciada.');
        cargarConfig();
      }) }, 'Reiniciar demostración')));
  }

  if (S.cfg.simulador) {
    const fTel = h('input', { name: 'telefono', placeholder: '376 4123456', required: true, inputmode: 'tel' });
    const fNom = h('input', { name: 'nombre', placeholder: 'Nombre que figura en WhatsApp' });
    const fProd = h('input', { list: 'dl-productos', placeholder: 'Opcional: simular link de un producto' });
    const fOri = h('select', null, h('option', { value: '' }, '— origen —'), S.cfg.origenes.map((o) => h('option', { value: o.codigo }, o.nombre)));
    const fTxt = h('textarea', { name: 'texto', rows: 2, required: true, placeholder: 'Hola! Quiero información…' });
    const fAd = h('select', null, h('option', { value: '' }, 'No, mensaje común'), h('option', { value: 'instagram' }, 'Anuncio de Instagram'), h('option', { value: 'facebook' }, 'Anuncio de Facebook'));
    const fAdTit = h('input', { placeholder: 'Título del anuncio (opcional)', disabled: true });
    fAd.addEventListener('change', () => { fAdTit.disabled = !fAd.value; });
    const armar = () => {
      const p = S.porCodigo.get(fProd.value.split(' · ')[0].trim());
      if (p) fTxt.value = `Hola! Quiero información sobre: ${p.nombre} (ref ${p.codigo}${fOri.value ? '-' + fOri.value : ''})`;
    };
    fProd.addEventListener('change', armar); fOri.addEventListener('change', armar);
    const fLin = h('select', { name: 'linea' }, [h('option', { value: '' }, 'Número principal'), ...lineasActivas().map((x) => h('option', { value: x.phone_number_id || '' }, x.nombre))]);
    secciones.push(h('div', { class: 'card' }, h('h3', null, '🧪 Simulador de consultas'),
      h('p', { class: 'small muted' }, 'Hace de cuenta que un cliente escribe al WhatsApp de la empresa. Probá con 376… (Posadas), 362… (Resistencia) o 351… (Córdoba, zona neutral). La provincia sale sola del número; si elegís un anuncio, el origen queda como "Anuncio Instagram" o "Anuncio Facebook".'),
      h('form', { class: 'form-grid', onsubmit: intentar(async (e) => {
        e.preventDefault();
        const { lead_id: id } = await api('POST', '/admin/simular', { telefono: fTel.value, nombre: fNom.value, texto: fTxt.value, anuncio: fAd.value, anuncio_titulo: fAdTit.value, linea: fLin.value });
        toast(`Consulta simulada (#${id}).`);
      }) },
      lineasActivas().length ? h('label', { class: 'full' }, 'Línea a la que escribe', fLin) : null,
      h('label', null, 'Teléfono del cliente', fTel), h('label', null, 'Nombre', fNom),
      h('label', null, 'Producto', fProd), h('label', null, 'Origen', fOri),
      h('label', null, '¿Viene de un anuncio?', fAd), h('label', null, 'Anuncio', fAdTit),
      h('label', { class: 'full' }, 'Mensaje', fTxt),
      h('div', { class: 'full' }, h('button', { class: 'btn btn-primary' }, 'Simular mensaje entrante')))));
  }
  $('#cfg-body').replaceChildren(...secciones);
});

// ---------- Configuración: líneas de WhatsApp ----------
async function recargarLineas() { S.cfg.lineas = await api('GET', '/lineas'); renderFiltroLinea(); }
// Acceso de un usuario: usuario + clave temporal, con opción de mandarlo por WhatsApp
const telLindo = (t) => (t?.startsWith('549') && t.length === 13 ? `${t.slice(3, 7)} ${t.slice(7)}` : `+${t}`);
async function mostrarAcceso(u, clave, nuevo = false) {
  const msg = `Hola ${u.nombre.split(' ')[0]}! Este es tu acceso al panel de consultas de Náutica Aire Libre:\n\n${location.origin}\nUsuario: ${u.usuario}\nClave temporal: ${clave}\n\nAl entrar te va a pedir que elijas una clave nueva.`;
  await dialogo({
    titulo: nuevo ? `Usuario ${u.usuario} creado` : `Clave temporal de ${u.nombre}`,
    cuerpo: [
      h('p', null, 'Usuario: ', h('b', null, u.usuario)),
      h('p', { class: 'secret' }, clave),
      h('p', { class: 'small muted' }, 'La tiene que cambiar al primer ingreso. Esta clave no se vuelve a mostrar.'),
      h('div', { class: 'row' },
        u.telefono && h('a', { class: 'btn btn-good', href: `https://wa.me/${u.telefono}?text=${encodeURIComponent(msg)}`, target: '_blank', rel: 'noopener' }, 'Mandar por WhatsApp'),
        h('button', { class: 'btn', type: 'button', onclick: async () => { await navigator.clipboard.writeText(msg); toast('Mensaje copiado.'); } }, 'Copiar mensaje')),
    ].filter(Boolean),
    ok: 'Listo', cancelar: null,
  });
}

function tarjetaReparto() {
  const modo = S.cfg.reparto || 'gerencia';
  const cambiar = intentar(async (e) => {
    const { modo: nuevo } = await api('PUT', '/admin/reparto', { modo: e.target.value });
    S.cfg.reparto = nuevo; toast(nuevo === 'gerencia' ? 'Ahora gerencia asigna cada consulta.' : 'Las consultas se reparten solas.');
    prepararPestanasReparto(); cargarConfig();
  });
  const opcion = (valor, titulo, desc) => h('label', { class: `reparto-op${modo === valor ? ' on' : ''}` },
    h('input', { type: 'radio', name: 'reparto', value: valor, checked: modo === valor, onchange: cambiar }),
    h('span', null, h('b', null, titulo), h('span', { class: 'small muted' }, desc)));
  return h('div', { class: 'card' }, h('h3', null, 'Reparto de consultas'),
    h('div', { class: 'reparto-ops' },
      opcion('gerencia', 'Solo gerencia asigna', 'Las consultas nuevas quedan en "Sin asignar" y gerencia elige qué vendedor atiende a cada cliente. El cliente queda con ese vendedor: si vuelve a escribir, le llega directo a él. Los vendedores no ven las consultas sin asignar.'),
      opcion('automatico', 'Automático', 'Cada consulta va al vendedor de su línea, de su zona o al que ya atendió a ese cliente. Si no hay ninguno, queda en "Sin tomar" y el primero que responde se la queda.')));
}

function tarjetaLineas() {
  const vendedores = () => S.cfg.usuarios.filter((u) => u.activo !== false);
  const optsVend = (sel) => [h('option', { value: '' }, repartoGerencia() ? 'Sin vendedor' : 'Sin vendedor (va a la bolsa)'), ...vendedores().map((u) => h('option', { value: u.id, selected: u.id === sel }, `${u.nombre}${u.rol === 'admin' ? ' (gerencia)' : ''}`))];
  const guardar = (x, campo) => intentar(async (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    await api('POST', '/admin/lineas', { id: x.id, [campo]: v });
    await recargarLineas(); toast('Línea guardada.');
    if (campo === 'activa') $('#lineas-lista').replaceChildren(...filas());
  });
  const filas = () => (S.cfg.lineas || []).map((x) => h('div', { class: `linea-row${x.activa ? '' : ' off'}` },
    h('label', null, 'Nombre', h('input', { value: x.nombre, maxlength: 40, onchange: guardar(x, 'nombre') })),
    h('label', null, 'Vendedor de la línea', h('select', { onchange: guardar(x, 'vendedor_id') }, optsVend(x.vendedor_id))),
    h('label', null, 'Número visible', h('input', { value: x.telefono || '', placeholder: '5493794000000', inputmode: 'numeric', onchange: guardar(x, 'telefono') })),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: x.activa, onchange: guardar(x, 'activa') }), 'Activa'),
    h('p', { class: 'small muted full' }, x.phone_number_id?.startsWith('sim-') ? 'Línea de prueba (solo simulador).' : `ID de Meta: ${x.phone_number_id || '—'}`)));
  const fNom = h('input', { name: 'nombre', required: true, maxlength: 40, placeholder: 'Corrientes' });
  const fPid = h('input', { name: 'phone_number_id', placeholder: 'Vacío = línea de prueba' });
  const fTel = h('input', { name: 'telefono', placeholder: '5493794000000', inputmode: 'numeric' });
  const fVen = h('select', { name: 'vendedor_id' }, optsVend(null));
  return h('div', { class: 'card' }, h('h3', null, 'Líneas de WhatsApp'),
    h('p', { class: 'small muted' }, repartoGerencia()
      ? 'Un número por provincia. Cada consulta se responde siempre desde el número por el que entró. Con "Solo gerencia asigna", el vendedor de la línea no se usa para repartir: es solo de referencia. Cuando un número nuevo recibe su primer mensaje, la línea aparece sola acá.'
      : 'Un número por provincia. Cada consulta llega al vendedor de su línea (salvo que el cliente tenga vendedor fijo) y se responde siempre desde el mismo número. Gerencia la puede reasignar. Cuando un número nuevo recibe su primer mensaje, la línea aparece sola acá: ponele nombre y vendedor.'),
    h('div', { id: 'lineas-lista', class: 'lineas-lista' }, ...filas()),
    h('details', { class: 'linea-nueva' }, h('summary', null, '+ Agregar línea'),
      h('form', { class: 'form-grid', onsubmit: intentar(async (e) => {
        e.preventDefault();
        await api('POST', '/admin/lineas', { nombre: fNom.value, phone_number_id: fPid.value, telefono: fTel.value, vendedor_id: fVen.value || null });
        await recargarLineas(); toast('Línea agregada.');
        $('#lineas-lista').replaceChildren(...filas()); e.target.reset();
      }) },
      h('label', null, 'Nombre (provincia o sucursal)', fNom), h('label', null, 'Vendedor de la línea', fVen),
      h('label', null, 'ID del número en Meta (Phone number ID)', fPid), h('label', null, 'Número visible', fTel),
      h('div', { class: 'full' }, h('button', { class: 'btn btn-primary' }, 'Agregar línea')))));
}

// ---------- Notificaciones push ----------
function b64ToUint8(b64) {
  const pad64 = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad64).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function prepararPush() {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.register('/sw.js').catch(() => null);
  if (!reg || !('PushManager' in window) || !('Notification' in window)) return;
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === 'granted') { api('POST', '/push/subscribe', { sub: sub.toJSON() }).catch(() => {}); return; }
  const btn = $('#btn-push');
  btn.hidden = Notification.permission === 'denied';
  btn.onclick = intentar(async () => {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Sin permiso no podemos avisarte de consultas nuevas.', true); return; }
    const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(S.cfg.vapidKey) });
    await api('POST', '/push/subscribe', { sub: s.toJSON() });
    btn.hidden = true;
    toast('Listo: te vamos a avisar aunque tengas la app cerrada.');
  });
}

// ---------- Arranque ----------
iniciar();
