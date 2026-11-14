'use strict';
// Configuración por variables de entorno (.env). Los parámetros de negocio
// (minutos, horario, zonas) se guardan en la base y se editan desde el panel.
const fs = require('node:fs');
const path = require('node:path');

// Carga simple de .env sin dependencias
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = (k, d = '') => (process.env[k] ?? d).trim();

const config = {
  port: Number(env('PORT', '3000')),
  baseUrl: env('BASE_URL', 'http://localhost:3000'),
  dataDir: path.resolve(env('DATA_DIR', path.join(__dirname, '..', 'data'))),
  sessionSecret: env('SESSION_SECRET'),
  production: env('NODE_ENV') === 'production',

  // WhatsApp Cloud API (Meta). Sin token el sistema corre en MODO DEMO:
  // los mensajes salientes se guardan pero no se envían.
  wa: {
    token: env('WA_TOKEN'),
    phoneNumberId: env('WA_PHONE_NUMBER_ID'),
    appSecret: env('WA_APP_SECRET'),
    verifyToken: env('WA_VERIFY_TOKEN'),
    apiVersion: env('WA_API_VERSION', 'v23.0'),
    displayNumber: env('WA_DISPLAY_NUMBER'), // ej. 5493764123456 (para armar links wa.me)
  },

  vapid: {
    subject: env('VAPID_SUBJECT', 'mailto:soporte@apextech.com.ar'),
  },

  tzOffsetMin: Number(env('TZ_OFFSET_MIN', '-180')), // Argentina UTC-3, sin horario de verano
};

config.demo = !config.wa.token || !config.wa.phoneNumberId;
// Modo demostración pública: carga datos de ejemplo, acceso con un clic y simulador de cliente.
// Solo se activa si WhatsApp NO está conectado, para que nunca se mezcle con datos reales.
config.demoMode = config.demo && env('DEMO_MODE') === '1';
config.demoClave = 'demo2026';

if (!config.sessionSecret) {
  if (config.production && !config.demoMode) {
    console.error('Falta SESSION_SECRET en el entorno. Abortando.');
    process.exit(1);
  }
  config.sessionSecret = require('node:crypto').randomBytes(32).toString('hex');
}

if (!fs.existsSync(config.dataDir)) fs.mkdirSync(config.dataDir, { recursive: true });

module.exports = config;
