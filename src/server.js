'use strict';
const path = require('node:path');
const express = require('express');
const config = require('./config');
require('./db');
const auth = require('./auth');
const engine = require('./engine');
const wa = require('./whatsapp');
const api = require('./api');

auth.seedUsers();

if (config.demoMode) {
  const { db } = require('./db');
  if (db.prepare('SELECT COUNT(*) n FROM leads').get().n === 0) {
    const n = require('./demo').cargarDemo();
    console.log(`[demo] ${n} consultas de ejemplo cargadas.`);
  }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if (config.production) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// ---------- Webhook de WhatsApp (Meta) ----------
app.get('/webhook', (req, res) => {
  const ok = req.query['hub.mode'] === 'subscribe' && config.wa.verifyToken && req.query['hub.verify_token'] === config.wa.verifyToken;
  if (ok) return res.status(200).send(String(req.query['hub.challenge']));
  res.sendStatus(403);
});

app.post('/webhook', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
  const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
  if (!wa.firmaValida(raw, req.get('X-Hub-Signature-256'))) return res.sendStatus(401);
  res.sendStatus(200); // Meta exige respuesta rápida; procesamos después
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
  for (const ev of wa.parsearWebhook(body)) {
    try {
      if (ev.kind === 'message') engine.procesarEntrante(ev);
      else if (ev.kind === 'echo') engine.procesarEco(ev);
      else if (ev.kind === 'status') engine.procesarEstado(ev);
    } catch (e) { console.error('[webhook]', ev.kind, e); }
  }
});

// ---------- Simulador público de cliente (solo modo demo) ----------
if (config.demoMode) app.use('/demo', express.json({ limit: '20kb' }), require('./demo-routes'));

// ---------- API del panel ----------
app.use('/api', express.json({ limit: '200kb' }), auth.requireAjaxHeader, api);

// ---------- Panel (archivos estáticos) ----------
const pub = path.join(__dirname, '..', 'public');
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, 'sw.js')); });
app.use(express.static(pub, { index: 'index.html', maxAge: '1h' }));
app.get('/healthz', (req, res) => res.json({ ok: true, demo: config.demo }));

engine.iniciarReloj();

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Náutica Leads escuchando en ${config.baseUrl} (puerto ${config.port})`);
    if (config.demo) console.log('⚠ MODO DEMO: sin credenciales de WhatsApp, los mensajes salientes no se envían.');
    if (config.demoMode) console.log(`★ Demostración pública activa: clave de todos los usuarios "${config.demoClave}", simulador en /cliente.html`);
  });
}

module.exports = app;
