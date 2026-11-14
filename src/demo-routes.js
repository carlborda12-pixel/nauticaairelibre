'use strict';
// Endpoints públicos del simulador de cliente. Solo se montan en modo demostración
// (DEMO_MODE=1 y WhatsApp sin conectar), así que nunca tocan conversaciones reales.
const express = require('express');
const crypto = require('node:crypto');
const { db } = require('./db');
const engine = require('./engine');
const catalog = require('./catalog');

const r = express.Router();

// Límite simple por IP: 40 mensajes por minuto
const hits = new Map();
function limitado(ip) {
  const now = Date.now();
  const a = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  a.push(now);
  hits.set(ip, a);
  return a.length > 40;
}

const DESTACADOS = ['GEUNA 540 FULL', 'ECLIPSE 19 SS CON Y SIN BAÑO - FULL', 'FISHING 6.0', 'BERMUDA 180 SPORT', 'G1 170', 'PRO FISHING'];
const WA_RE = /^549\d{10}$/;

r.get('/accesos', (req, res) => {
  const productos = DESTACADOS.map((n) => db.prepare('SELECT codigo, nombre FROM catalogo WHERE nombre = ?').get(n)).filter(Boolean);
  res.json({ productos, origenes: catalog.ORIGENES.filter((o) => ['IG', 'IGH', 'FB', 'WEB', 'ML', 'QR'].includes(o.codigo)) });
});

r.post('/mensaje', (req, res) => {
  if (limitado(req.ip)) return res.status(429).json({ error: 'Demasiados mensajes, esperá un minuto.' });
  const waId = String(req.body?.wa || '');
  const texto = String(req.body?.texto || '').trim().slice(0, 1000);
  const nombre = String(req.body?.nombre || '').trim().slice(0, 60) || null;
  if (!WA_RE.test(waId)) return res.status(400).json({ error: 'Número inválido.' });
  if (!texto) return res.status(400).json({ error: 'Escribí un mensaje.' });
  engine.procesarEntrante({
    waId, nombre,
    msg: { id: `cli-${crypto.randomUUID()}`, type: 'text', text: { body: texto }, timestamp: String(Math.floor(Date.now() / 1000)) },
  });
  res.json({ ok: true });
});

// Lo que el cliente ve en su WhatsApp: sus mensajes y las respuestas (nunca las notas internas)
r.get('/conversacion', (req, res) => {
  const waId = String(req.query.wa || '');
  if (!WA_RE.test(waId)) return res.status(400).json({ error: 'Número inválido.' });
  const c = db.prepare('SELECT id FROM contacts WHERE wa_id = ?').get(waId);
  if (!c) return res.json({ mensajes: [] });
  const mensajes = db.prepare(`
    SELECT m.id, m.direccion, m.cuerpo, m.created_at, m.estado
    FROM messages m JOIN leads l ON l.id = m.lead_id
    WHERE l.contact_id = ? AND m.direccion IN ('in','out') ORDER BY m.created_at, m.id`).all(c.id);
  // El cliente ve "leído" cuando el vendedor asignado abrió la conversación
  const abierto = db.prepare("SELECT no_leidos, estado FROM leads WHERE contact_id = ? AND estado != 'cerrado' ORDER BY id DESC LIMIT 1").get(c.id);
  res.json({ mensajes, leido: abierto ? abierto.no_leidos === 0 && abierto.estado === 'asignado' : true });
});

module.exports = r;
