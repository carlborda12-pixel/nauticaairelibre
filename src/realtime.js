'use strict';
// Tiempo real: Server-Sent Events para el panel abierto + Web Push para el celular.
const webpush = require('web-push');
const config = require('./config');
const { db, getSetting, setSetting } = require('./db');

// ---------- SSE ----------
const clients = new Map(); // userId -> Set<res>

function conectar(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 4000\n\n');
  const uid = req.user.id;
  if (!clients.has(uid)) clients.set(uid, new Set());
  clients.get(uid).add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.get(uid)?.delete(res); });
}

/** Avisa a los paneles abiertos que algo cambió. userIds = null => a todos. */
function emitir(tipo, data, userIds = null) {
  const msg = `event: ${tipo}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [uid, set] of clients) {
    if (userIds && !userIds.includes(uid)) continue;
    for (const res of set) res.write(msg);
  }
}

const conectados = () => [...clients.entries()].filter(([, s]) => s.size > 0).map(([uid]) => uid);

// ---------- Web Push ----------
function vapidKeys() {
  let keys = getSetting('vapid');
  if (!keys?.publicKey) {
    keys = webpush.generateVAPIDKeys();
    setSetting('vapid', keys);
  }
  return keys;
}
const keys = vapidKeys();
webpush.setVapidDetails(config.vapid.subject, keys.publicKey, keys.privateKey);

function guardarSuscripcion(userId, sub) {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint)) throw new Error('Suscripción inválida');
  db.prepare(`INSERT INTO push_subs(user_id,endpoint,data,created_at) VALUES(?,?,?,?)
              ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, data=excluded.data`)
    .run(userId, sub.endpoint, JSON.stringify(sub), Date.now());
}

async function push(userIds, payload) {
  if (!userIds?.length) return;
  const subs = db.prepare(`SELECT * FROM push_subs WHERE user_id IN (${userIds.map(() => '?').join(',')})`).all(...userIds);
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(JSON.parse(s.data), JSON.stringify(payload), { TTL: 600, urgency: 'high' });
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE id = ?').run(s.id);
    }
  }));
}

module.exports = { conectar, emitir, conectados, push, guardarSuscripcion, vapidPublicKey: () => keys.publicKey };
