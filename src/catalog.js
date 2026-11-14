'use strict';
const { db } = require('./db');

// Orígenes para los links de WhatsApp. El código viaja en el mensaje prellenado: "(ref C12-IG)"
const ORIGENES = [
  { codigo: 'IG', nombre: 'Instagram publicación' },
  { codigo: 'IGH', nombre: 'Instagram historia' },
  { codigo: 'FB', nombre: 'Facebook publicación' },
  { codigo: 'FBH', nombre: 'Facebook historia' },
  { codigo: 'WEB', nombre: 'Página web' },
  { codigo: 'QR', nombre: 'QR / cartel' },
  { codigo: 'ML', nombre: 'Mercado Libre' },
  { codigo: 'NC', nombre: 'Nación Conecta / Banco Nación' },
];
const ORIGEN_ANUNCIO = 'Anuncio Meta';
const ORIGEN_DIRECTO = 'Directo (sin link)';
const ORIGENES_TODOS = [...ORIGENES.map((o) => o.nombre), ORIGEN_ANUNCIO, ORIGEN_DIRECTO, 'Otro'];

// Etapas = tipos de movimiento de la planilla
const ETAPAS = ['Nueva consulta', 'Llamada/contacto', 'Presupuesto enviado', 'Oferta enviada', 'Visita', 'Otro movimiento'];

const norm = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toUpperCase().replace(/[^A-Z0-9,.]+/g, ' ').replace(/\s+/g, ' ').trim();

let cache = null;
function productos() {
  if (!cache) {
    cache = db.prepare('SELECT id, codigo, nombre, categoria FROM catalogo WHERE activo = 1').all()
      .map((p) => ({ ...p, n: norm(p.nombre), tokens: norm(p.nombre).split(' ') }));
  }
  return cache;
}
function invalidarCache() { cache = null; }

const REF_RE = /\bref[:\s#-]*([CMEUOA]\d{1,3}|X)(?:[-_ ]([A-Z]{2,4}))?\b/i;

/**
 * Detecta producto y origen a partir del texto del primer mensaje
 * y, si vino de un anuncio Click-to-WhatsApp, del objeto referral.
 */
function detectar(texto, referral) {
  let producto = null;
  let origen = null;
  let via = null;

  const m = String(texto || '').match(REF_RE);
  if (m) {
    producto = productos().find((p) => p.codigo === m[1].toUpperCase()) || null;
    const o = m[2] && ORIGENES.find((x) => x.codigo === m[2].toUpperCase());
    if (o) origen = o.nombre;
    if (producto) via = 'ref';
  }

  if (referral) {
    origen = referral.source_type === 'ad' ? ORIGEN_ANUNCIO : (origen || 'Publicación Meta');
  }

  if (!producto) {
    const fuente = [texto, referral?.headline, referral?.body].filter(Boolean).join(' ');
    producto = buscarPorNombre(fuente);
    if (producto) via = 'nombre';
  }

  return { producto, origen: origen || ORIGEN_DIRECTO, via };
}

// Busca el producto mencionado en el texto: primero nombre completo, después
// prefijos de 2+ palabras que incluyan un número (ej. "GEUNA 540", "ECLIPSE 19").
function buscarPorNombre(texto) {
  const t = ` ${norm(texto)} `;
  if (t.trim().length < 3) return null;
  let best = null;
  let bestScore = 0;
  const prioridad = { Casco: 3, 'Equipo armado': 2, Motor: 1 };
  for (const p of productos()) {
    if (p.categoria === 'Otro' || p.categoria === 'Usadas' || p.categoria === 'Automóviles') continue;
    let score = 0;
    if (t.includes(` ${p.n} `)) score = 1000 + p.n.length;
    else {
      for (let k = p.tokens.length - 1; k >= 2; k--) {
        const pref = p.tokens.slice(0, k).join(' ');
        if (/\d/.test(pref) && t.includes(` ${pref} `)) { score = pref.length * 10 + (prioridad[p.categoria] || 0); break; }
      }
    }
    // a igual puntaje, la versión más corta (más "base") gana
    if (score > bestScore || (score === bestScore && score > 0 && p.n.length < best.n.length)) {
      best = p; bestScore = score;
    }
  }
  return best ? { id: best.id, codigo: best.codigo, nombre: best.nombre, categoria: best.categoria } : null;
}

function textoPrellenado(producto, origenCodigo) {
  const base = producto ? `Hola! Quiero información sobre: ${producto.nombre}` : 'Hola! Quiero hacer una consulta';
  const ref = producto ? `${producto.codigo}${origenCodigo ? '-' + origenCodigo : ''}` : (origenCodigo ? `X-${origenCodigo}` : '');
  return ref ? `${base} (ref ${ref})` : base;
}

module.exports = {
  ORIGENES, ORIGEN_ANUNCIO, ORIGEN_DIRECTO, ORIGENES_TODOS, ETAPAS,
  detectar, buscarPorNombre, textoPrellenado, productos, invalidarCache, norm,
};
