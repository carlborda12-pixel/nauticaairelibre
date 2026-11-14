'use strict';
// Integración con WhatsApp Cloud API (Meta).
// Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
const crypto = require('node:crypto');
const config = require('./config');

const graph = (p) => `https://graph.facebook.com/${config.wa.apiVersion}/${p}`;

// Verifica X-Hub-Signature-256 con el App Secret sobre el cuerpo crudo.
function firmaValida(rawBody, header) {
  if (!config.wa.appSecret) return !config.production; // en desarrollo se permite sin secreto
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', config.wa.appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Convierte el payload del webhook en una lista plana de eventos:
 *  { kind: 'message', waId, nombre, msg }        mensaje entrante del cliente
 *  { kind: 'echo', waId, msg }                    mensaje enviado desde la app del celular (coexistencia)
 *  { kind: 'status', waMsgId, status, error }     estado de un mensaje saliente
 */
function parsearWebhook(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (ch.field === 'messages') {
        const nombres = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
        for (const msg of v.messages || []) out.push({ kind: 'message', waId: msg.from, nombre: nombres[msg.from] || null, msg });
        for (const st of v.statuses || []) {
          out.push({ kind: 'status', waMsgId: st.id, status: st.status, error: st.errors?.[0] ? `${st.errors[0].code} ${st.errors[0].title}` : null });
        }
      } else if (ch.field === 'smb_message_echoes') {
        for (const msg of v.message_echoes || []) out.push({ kind: 'echo', waId: msg.to, msg });
      }
    }
  }
  return out;
}

// Extrae texto legible y metadatos de cualquier tipo de mensaje
function contenido(msg) {
  const t = msg.type;
  const media = msg[t]?.id || null;
  switch (t) {
    case 'text': return { tipo: 'text', cuerpo: msg.text?.body || '', media: null };
    case 'image': case 'video': case 'document': case 'sticker':
      return { tipo: t, cuerpo: msg[t]?.caption || msg[t]?.filename || '', media };
    case 'audio': return { tipo: 'audio', cuerpo: '', media };
    case 'location': return { tipo: 'location', cuerpo: `📍 ${msg.location?.name || ''} ${msg.location?.latitude},${msg.location?.longitude}`.trim(), media: null };
    case 'button': return { tipo: 'text', cuerpo: msg.button?.text || '', media: null };
    case 'interactive': {
      const r = msg.interactive?.button_reply || msg.interactive?.list_reply;
      return { tipo: 'text', cuerpo: r?.title || '', media: null };
    }
    case 'contacts': return { tipo: 'contacts', cuerpo: '👤 Contacto compartido', media: null };
    case 'reaction': return { tipo: 'reaction', cuerpo: msg.reaction?.emoji || '', media: null };
    default: return { tipo: t || 'unknown', cuerpo: '[Mensaje no soportado]', media: null };
  }
}

async function apiPost(pathPart, payload) {
  const r = await fetch(graph(pathPart), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.wa.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = data?.error || {};
    const err = new Error(e.error_user_msg || e.message || `HTTP ${r.status}`);
    err.code = e.code;
    throw err;
  }
  return data;
}

/** Envía texto libre. Solo funciona dentro de la ventana de 24 h desde el último mensaje del cliente. */
async function enviarTexto(waId, texto) {
  if (config.demo) return { id: `demo-${crypto.randomUUID()}`, simulado: true };
  const data = await apiPost(`${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: waId,
    type: 'text', text: { preview_url: true, body: texto },
  });
  return { id: data.messages?.[0]?.id, simulado: false };
}

/** Envía una plantilla aprobada (para escribir fuera de la ventana de 24 h). */
async function enviarPlantilla(waId, nombre, idioma = 'es_AR', variables = []) {
  if (config.demo) return { id: `demo-${crypto.randomUUID()}`, simulado: true };
  const components = variables.length
    ? [{ type: 'body', parameters: variables.map((v) => ({ type: 'text', text: String(v) })) }]
    : undefined;
  const data = await apiPost(`${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp', to: waId, type: 'template',
    template: { name: nombre, language: { code: idioma }, components },
  });
  return { id: data.messages?.[0]?.id, simulado: false };
}

async function marcarLeido(waMsgId) {
  if (config.demo || !waMsgId) return;
  try { await apiPost(`${config.wa.phoneNumberId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: waMsgId }); }
  catch { /* no es crítico */ }
}

/** Descarga un archivo multimedia (para mostrarlo en el panel sin exponer el token). */
async function descargarMedia(mediaId) {
  if (config.demo) return null;
  const meta = await fetch(graph(mediaId), { headers: { Authorization: `Bearer ${config.wa.token}` } }).then((r) => r.json());
  if (!meta?.url) return null;
  const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${config.wa.token}` } });
  if (!r.ok) return null;
  return { mime: meta.mime_type || r.headers.get('content-type'), buffer: Buffer.from(await r.arrayBuffer()) };
}

// Código de error de Meta cuando la ventana de 24 h está cerrada
const ERROR_VENTANA = 131047;

module.exports = { firmaValida, parsearWebhook, contenido, enviarTexto, enviarPlantilla, marcarLeido, descargarMedia, ERROR_VENTANA };
