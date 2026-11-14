'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(path.join(config.dataDir, 'leads.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  usuario TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('vendedor','admin')),
  recibe_leads INTEGER NOT NULL DEFAULT 1,
  activo INTEGER NOT NULL DEFAULT 1,
  debe_cambiar_pass INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS catalogo (
  id INTEGER PRIMARY KEY,
  codigo TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  categoria TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  wa_id TEXT NOT NULL UNIQUE,          -- número tal como lo informa WhatsApp (549...)
  telefono TEXT NOT NULL,              -- 10 dígitos, igual que TelNorm de la planilla
  nombre TEXT,
  localidad TEXT,
  provincia TEXT,
  titular_id INTEGER REFERENCES users(id),
  ultima_actividad INTEGER,            -- último movimiento del titular (renueva los 30 días)
  vendido INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  producto_id INTEGER REFERENCES catalogo(id),
  origen TEXT NOT NULL DEFAULT 'Directo',
  referral TEXT,                       -- JSON del anuncio (Click-to-WhatsApp) si vino de uno
  estado TEXT NOT NULL CHECK (estado IN ('pendiente','asignado','cerrado')),
  etapa TEXT NOT NULL DEFAULT 'Nueva consulta',
  resultado TEXT CHECK (resultado IN ('vendido','perdido')),
  monto_usd REAL,
  motivo_asignacion TEXT,              -- tomado | titular | zona | reasignado
  asignado_a INTEGER REFERENCES users(id),
  asignado_at INTEGER,
  vence_at INTEGER,                    -- hasta cuándo tiene para responder (reloj de 20 min)
  alerta_pool_enviada INTEGER NOT NULL DEFAULT 0,
  primera_respuesta_at INTEGER,
  primera_respuesta_por INTEGER REFERENCES users(id),
  ultimo_in_at INTEGER,
  ultimo_out_at INTEGER,
  no_leidos INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  cerrado_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_leads_estado ON leads(estado);
CREATE INDEX IF NOT EXISTS idx_leads_asignado ON leads(asignado_a);
CREATE INDEX IF NOT EXISTS idx_leads_contact ON leads(contact_id);
CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  direccion TEXT NOT NULL CHECK (direccion IN ('in','out','nota')),
  user_id INTEGER REFERENCES users(id),
  tipo TEXT NOT NULL DEFAULT 'text',
  cuerpo TEXT,
  media_id TEXT,
  wa_msg_id TEXT UNIQUE,
  estado TEXT,                         -- sent | delivered | read | failed | simulado | celular
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_lead ON messages(lead_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  lead_id INTEGER REFERENCES leads(id),
  tipo TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  detalle TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ev_lead ON events(lead_id);

CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// ---------- Parámetros de negocio (editables desde el panel) ----------
const DEFAULT_SETTINGS = {
  minutos_respuesta: 20,
  dias_titular: 30,
  horario: { activo: true, dias: [1, 2, 3, 4, 5, 6], desde: '08:00', hasta: '20:00' },
  zonas: {
    activo: true,
    // Prefijos de área del número (sin 0 ni 15). Editables desde Configuración.
    lista: [
      { nombre: 'Posadas', prefijos: ['376'], titular: 'Jorge' },
      { nombre: 'Resistencia', prefijos: ['362'], titular: 'Juanchi' },
    ],
  },
  // Plantilla aprobada en Meta para retomar contacto pasadas las 24 h
  plantilla: { nombre: '', idioma: 'es_AR', usa_nombre: true, texto: '' },
  bienvenida: {
    activo: false,
    texto: '¡Hola! Gracias por escribir a Náutica Aire Libre. En unos minutos te responde un asesor.',
  },
};

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return structuredClone(DEFAULT_SETTINGS[key]);
  try { return JSON.parse(row.value); } catch { return structuredClone(DEFAULT_SETTINGS[key]); }
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value));
}
function allSettings() {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = getSetting(k);
  return out;
}

// ---------- Catálogo inicial (exportado de la planilla, hoja LISTAS) ----------
function seedCatalogo() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM catalogo').get().n;
  if (n > 0) return;
  const file = path.join(__dirname, '..', 'data', 'catalogo.json');
  if (!fs.existsSync(file)) return;
  const { productos } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ins = db.prepare('INSERT INTO catalogo(codigo,nombre,categoria) VALUES(?,?,?)');
  tx(() => { for (const p of productos) ins.run(p.codigo, p.nombre, p.categoria); });
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

function logEvent(leadId, tipo, userId = null, detalle = null) {
  db.prepare('INSERT INTO events(lead_id,tipo,user_id,detalle,created_at) VALUES(?,?,?,?,?)')
    .run(leadId, tipo, userId, detalle == null ? null : String(detalle), Date.now());
}

seedCatalogo();

module.exports = { db, tx, getSetting, setSetting, allSettings, logEvent, DEFAULT_SETTINGS };
