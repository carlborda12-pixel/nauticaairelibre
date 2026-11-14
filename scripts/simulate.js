'use strict';
// Envía un webhook firmado al servidor, igual que lo haría Meta.
// Uso: node scripts/simulate.js 3764123456 "Hola! Quiero info de la GEUNA 540" "Nombre Apellido"
require('../src/config');
const crypto = require('node:crypto');
const { aWaId } = require('../src/phone');

const [tel = '3514111111', texto = 'Hola! Quiero información', nombre = 'Cliente de prueba'] = process.argv.slice(2);
const url = process.env.WEBHOOK_URL || `http://localhost:${process.env.PORT || 3000}/webhook`;
const waId = aWaId(tel);
const body = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: 'demo', phone_number_id: 'demo' },
    contacts: [{ profile: { name: nombre }, wa_id: waId }],
    messages: [{ from: waId, id: `wamid.SIM${Date.now()}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: texto } }],
  } }] }],
});
const headers = { 'Content-Type': 'application/json' };
if (process.env.WA_APP_SECRET) headers['X-Hub-Signature-256'] = 'sha256=' + crypto.createHmac('sha256', process.env.WA_APP_SECRET).update(body).digest('hex');

fetch(url, { method: 'POST', headers, body })
  .then((r) => console.log(`${r.status} → ${url} (${waId}: "${texto}")`))
  .catch((e) => { console.error('No pude conectar:', e.message); process.exit(1); });
