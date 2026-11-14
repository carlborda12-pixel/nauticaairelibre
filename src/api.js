'use strict';
const express = require('express');
const QRCode = require('qrcode');
const config = require('./config');
const { db, getSetting, setSetting, allSettings, logEvent } = require('./db');
const auth = require('./auth');
const engine = require('./engine');
const catalog = require('./catalog');
const rt = require('./realtime');
const wa = require('./whatsapp');
const { metricas, exportarCSV } = require('./metrics');
const { aWaId, formatear } = require('./phone');

const r = express.Router();
const { ErrorNegocio } = engine;

// Envuelve handlers async y traduce errores de negocio a respuestas JSON
const h = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof ErrorNegocio) return res.status(e.status).json({ error: e.message });
    console.error('[api]', req.method, req.path, e);
    res.status(500).json({ error: 'Error interno. Probá de nuevo.' });
  }
};
const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ErrorNegocio('Id inválido.');
  return id;
};
const DUMMY_HASH = auth.hashPassword(require('node:crypto').randomBytes(16).toString('hex'));
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// ---------------- Sesión ----------------
r.post('/login', h((req, res) => {
  const usuario = str(req.body?.usuario, 40).toLowerCase();
  const clave = String(req.body?.clave ?? '');
  const key = `${req.ip}|${usuario}`;
  if (auth.loginRateLimited(key)) throw new ErrorNegocio('Demasiados intentos. Esperá 15 minutos.', 429);
  const u = db.prepare('SELECT * FROM users WHERE usuario = ? AND activo = 1').get(usuario);
  // si el usuario no existe igual calculamos un hash, para no revelar por tiempo de respuesta qué usuarios existen
  const ok = auth.verifyPassword(clave, u ? u.pass_hash : DUMMY_HASH);
  if (!u || !ok) {
    auth.registerFailedLogin(key);
    throw new ErrorNegocio('Usuario o clave incorrectos.', 401);
  }
  auth.createSessionCookie(res, u);
  return { user: auth.publicUser(u) };
}));

r.post('/logout', h((req, res) => { auth.clearSessionCookie(res); }));

// Datos para el acceso rápido de la demostración (solo modo demo)
r.get('/demo-info', h(() => {
  if (!config.demoMode) return { demo: false };
  return {
    demo: true, clave: config.demoClave,
    usuarios: db.prepare('SELECT nombre, usuario, rol FROM users WHERE activo = 1 ORDER BY rol DESC, id').all(),
  };
}));

r.use(auth.requireAuth);

r.get('/me', h((req) => ({
  user: auth.publicUser(req.user),
  demo: config.demo,
  simulador: config.demo || process.env.ALLOW_SIMULATOR === '1',
  demoMode: config.demoMode,
  waNumber: config.wa.displayNumber || null,
  vapidKey: rt.vapidPublicKey(),
  origenes: catalog.ORIGENES,
  origenesTodos: catalog.ORIGENES_TODOS,
  etapas: catalog.ETAPAS,
  minutos: Number(getSetting('minutos_respuesta')) || 20,
  usuarios: db.prepare('SELECT id, nombre, rol, recibe_leads FROM users WHERE activo = 1 ORDER BY rol DESC, nombre').all(),
  plantilla: !!getSetting('plantilla')?.nombre,
})));

r.post('/me/clave', h((req, res) => {
  const actual = String(req.body?.actual ?? '');
  const nueva = String(req.body?.nueva ?? '');
  if (!auth.verifyPassword(actual, req.user.pass_hash)) throw new ErrorNegocio('La clave actual no es correcta.', 400);
  if (nueva.length < 8) throw new ErrorNegocio('La clave nueva debe tener al menos 8 caracteres.');
  const hash = auth.hashPassword(nueva);
  db.prepare('UPDATE users SET pass_hash = ?, debe_cambiar_pass = 0 WHERE id = ?').run(hash, req.user.id);
  auth.createSessionCookie(res, { ...req.user, pass_hash: hash });
}));

r.post('/push/subscribe', h((req) => { rt.guardarSuscripcion(req.user.id, req.body?.sub); }));

r.get('/stream', (req, res) => rt.conectar(req, res));

// ---------------- Leads ----------------
const LISTA_SQL = `
  SELECT l.id, l.estado, l.etapa, l.resultado, l.monto_usd, l.origen, l.motivo_asignacion, l.asignado_a, l.vence_at,
         l.created_at, l.ultimo_in_at, l.ultimo_out_at, l.no_leidos, l.primera_respuesta_at,
         c.nombre, c.wa_id, c.telefono, p.nombre AS producto, p.codigo AS producto_codigo, u.nombre AS asignado_nombre,
         (SELECT m.cuerpo FROM messages m WHERE m.lead_id = l.id AND m.direccion != 'nota' ORDER BY m.id DESC LIMIT 1) AS ultimo_texto,
         (SELECT m.tipo FROM messages m WHERE m.lead_id = l.id AND m.direccion != 'nota' ORDER BY m.id DESC LIMIT 1) AS ultimo_tipo,
         (SELECT m.direccion FROM messages m WHERE m.lead_id = l.id AND m.direccion != 'nota' ORDER BY m.id DESC LIMIT 1) AS ultimo_dir
  FROM leads l
  JOIN contacts c ON c.id = l.contact_id
  LEFT JOIN catalogo p ON p.id = l.producto_id
  LEFT JOIN users u ON u.id = l.asignado_a`;

r.get('/leads', h((req) => {
  const me = req.user;
  const vista = str(req.query.vista, 20) || 'pool';
  const where = [];
  const args = [];
  if (vista === 'pool') where.push("l.estado = 'pendiente'");
  else if (vista === 'mios') { where.push("l.estado = 'asignado' AND l.asignado_a = ?"); args.push(me.id); }
  else if (vista === 'todos') {
    if (me.rol !== 'admin') throw new ErrorNegocio('Solo gerencia.', 403);
    where.push("l.estado != 'cerrado'");
  } else if (vista === 'cerrados') {
    where.push("l.estado = 'cerrado'");
    if (me.rol !== 'admin') { where.push('l.asignado_a = ?'); args.push(me.id); }
  } else throw new ErrorNegocio('Vista inválida.');
  const q = str(req.query.q, 60);
  if (q) {
    where.push('(c.nombre LIKE ? OR c.telefono LIKE ? OR p.nombre LIKE ?)');
    const like = `%${q.replace(/[%_]/g, '')}%`;
    args.push(like, like, like);
  }
  const orden = vista === 'cerrados' ? 'l.cerrado_at DESC' : 'COALESCE(l.ultimo_in_at, l.created_at) DESC';
  const leads = db.prepare(`${LISTA_SQL} WHERE ${where.join(' AND ')} ORDER BY ${orden} LIMIT 300`).all(...args);

  const cuenta = (sql, ...a) => db.prepare(sql).get(...a).n;
  const counts = {
    pool: cuenta("SELECT COUNT(*) n FROM leads WHERE estado='pendiente'"),
    mios: cuenta("SELECT COUNT(*) n FROM leads WHERE estado='asignado' AND asignado_a=?", me.id),
    mios_no_leidos: cuenta("SELECT COUNT(*) n FROM leads WHERE estado='asignado' AND asignado_a=? AND no_leidos>0", me.id),
    todos: me.rol === 'admin' ? cuenta("SELECT COUNT(*) n FROM leads WHERE estado!='cerrado'") : null,
  };
  return { leads, counts, ahora: Date.now() };
}));

r.get('/leads/:id', h((req) => {
  const id = idParam(req);
  const lead = engine.leadPorId(id);
  engine.exigirVer(req.user, lead);
  engine.marcarVisto(id, req.user);
  const detalle = db.prepare(`${LISTA_SQL} WHERE l.id = ?`).get(id);
  const contacto = db.prepare(`SELECT c.*, u.nombre AS titular_nombre FROM contacts c LEFT JOIN users u ON u.id = c.titular_id WHERE c.id = ?`).get(lead.contact_id);
  const mensajes = db.prepare(`SELECT m.id, m.direccion, m.tipo, m.cuerpo, m.media_id, m.estado, m.error, m.created_at, u.nombre AS autor
                               FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.lead_id = ? ORDER BY m.created_at, m.id`).all(id);
  const eventos = db.prepare(`SELECT e.tipo, e.detalle, e.created_at, u.nombre AS usuario FROM events e LEFT JOIN users u ON u.id = e.user_id
                              WHERE e.lead_id = ? ORDER BY e.id`).all(id);
  const verHistorial = req.user.rol === 'admin' || lead.asignado_a === req.user.id;
  const historial = verHistorial ? db.prepare(`SELECT l.id, l.created_at, l.estado, l.resultado, l.monto_usd, p.nombre AS producto, u.nombre AS vendedor
                    FROM leads l LEFT JOIN catalogo p ON p.id = l.producto_id LEFT JOIN users u ON u.id = l.asignado_a
                    WHERE l.contact_id = ? AND l.id != ? ORDER BY l.id DESC`).all(lead.contact_id, id) : [];
  return {
    lead: { ...detalle, producto_id: lead.producto_id, referral: lead.referral ? JSON.parse(lead.referral) : null, primera_respuesta_por: lead.primera_respuesta_por },
    contacto: { ...contacto, telefono_fmt: formatear(contacto.wa_id) },
    mensajes, eventos, historial, ahora: Date.now(),
    ventana_abierta: !!lead.ultimo_in_at && Date.now() - lead.ultimo_in_at < 864e5,
  };
}));

r.post('/leads/:id/tomar', h((req) => { engine.tomar(idParam(req), req.user); }));
r.post('/leads/:id/liberar', h((req) => { engine.liberar(idParam(req), req.user); }));
r.post('/leads/:id/reasignar', auth.requireAdmin, h((req) => { engine.reasignar(idParam(req), req.user, Number(req.body?.user_id)); }));
r.post('/leads/:id/mensajes', h(async (req) => { await engine.enviarMensaje(idParam(req), req.user, req.body?.texto); }));
r.post('/leads/:id/plantilla', h(async (req) => { await engine.enviarPlantilla(idParam(req), req.user); }));
r.post('/leads/:id/notas', h((req) => { engine.nota(idParam(req), req.user, req.body?.texto); }));
r.patch('/leads/:id', h((req) => {
  const b = req.body || {};
  const cambios = {};
  for (const k of ['etapa', 'origen', 'nombre', 'localidad', 'provincia']) if (b[k] !== undefined) cambios[k] = str(b[k], 120);
  if (b.producto_id !== undefined) cambios.producto_id = b.producto_id ? Number(b.producto_id) : null;
  engine.actualizar(idParam(req), req.user, cambios);
}));
r.post('/leads/:id/cerrar', h((req) => { engine.cerrar(idParam(req), req.user, str(req.body?.resultado, 20), req.body?.monto); }));
r.post('/leads/:id/reabrir', h((req) => { engine.reabrir(idParam(req), req.user); }));

// Multimedia: solo si el usuario puede ver el lead al que pertenece
r.get('/media/:mediaId', async (req, res) => {
  try {
    const m = db.prepare('SELECT lead_id FROM messages WHERE media_id = ?').get(String(req.params.mediaId));
    const lead = m && engine.leadPorId(m.lead_id);
    if (!lead || !engine.puedeVer(req.user, lead)) return res.status(404).end();
    const f = await wa.descargarMedia(String(req.params.mediaId));
    if (!f) return res.status(404).end();
    res.set('Content-Type', f.mime || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('Content-Disposition', 'inline');
    res.send(f.buffer);
  } catch { res.status(502).end(); }
});

// ---------------- Catálogo y links ----------------
r.get('/catalogo', h(() => ({
  productos: db.prepare('SELECT id, codigo, nombre, categoria FROM catalogo WHERE activo = 1 ORDER BY categoria, id').all(),
})));

r.get('/links', h(async (req) => {
  const numero = String(req.query.numero || config.wa.displayNumber || '').replace(/\D/g, '');
  if (!numero) throw new ErrorNegocio('Configurá WA_DISPLAY_NUMBER (el número de WhatsApp de la empresa) o ingresalo arriba.', 422);
  const producto = req.query.codigo ? db.prepare('SELECT * FROM catalogo WHERE codigo = ?').get(str(req.query.codigo, 10)) : null;
  const origen = catalog.ORIGENES.find((o) => o.codigo === str(req.query.origen, 5));
  const texto = catalog.textoPrellenado(producto, origen?.codigo);
  const url = `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return { url, texto, qr };
}));

// ---------------- Gerencia ----------------
const rango = (req) => {
  const off = config.tzOffsetMin * 60e3;
  const parse = (s, def) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - off : def;
  };
  const hoy = new Date(Date.now() + off);
  const inicioMes = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1) - off;
  const desde = parse(req.query.desde, inicioMes);
  const hasta = parse(req.query.hasta, Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate()) - off) + 864e5;
  if (hasta <= desde) throw new ErrorNegocio('Rango de fechas inválido.');
  return { desde, hasta };
};

r.get('/metricas', auth.requireAdmin, h((req) => { const { desde, hasta } = rango(req); return metricas(desde, hasta); }));

r.get('/export.csv', auth.requireAdmin, (req, res) => {
  try {
    const { desde, hasta } = rango(req);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="leads-nautica-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(exportarCSV(desde, hasta));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

r.get('/admin/usuarios', auth.requireAdmin, h(() => ({
  usuarios: db.prepare('SELECT * FROM users ORDER BY activo DESC, rol DESC, nombre').all().map(auth.publicUser),
})));

r.post('/admin/usuarios', auth.requireAdmin, h((req) => {
  const nombre = str(req.body?.nombre, 40);
  const usuario = str(req.body?.usuario, 30).toLowerCase();
  const rol = req.body?.rol === 'admin' ? 'admin' : 'vendedor';
  if (!nombre || !/^[a-z0-9._-]{3,30}$/.test(usuario)) throw new ErrorNegocio('Nombre y usuario (3-30 letras/números) son obligatorios.');
  if (db.prepare('SELECT 1 FROM users WHERE usuario = ?').get(usuario)) throw new ErrorNegocio('Ese usuario ya existe.');
  const clave = auth.randomPassword();
  db.prepare('INSERT INTO users(nombre,usuario,pass_hash,rol,recibe_leads,created_at) VALUES(?,?,?,?,?,?)')
    .run(nombre, usuario, auth.hashPassword(clave), rol, rol === 'vendedor' ? 1 : 0, Date.now());
  return { clave };
}));

r.patch('/admin/usuarios/:id', auth.requireAdmin, h((req) => {
  const id = idParam(req);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw new ErrorNegocio('No existe.', 404);
  const b = req.body || {};
  if (id === req.user.id && (b.activo === false || b.rol === 'vendedor')) throw new ErrorNegocio('No podés desactivarte ni quitarte el rol a vos mismo.');
  if (b.nombre !== undefined) db.prepare('UPDATE users SET nombre = ? WHERE id = ?').run(str(b.nombre, 40) || u.nombre, id);
  if (b.rol !== undefined) db.prepare('UPDATE users SET rol = ? WHERE id = ?').run(b.rol === 'admin' ? 'admin' : 'vendedor', id);
  if (b.recibe_leads !== undefined) db.prepare('UPDATE users SET recibe_leads = ? WHERE id = ?').run(b.recibe_leads ? 1 : 0, id);
  if (b.activo !== undefined) {
    db.prepare('UPDATE users SET activo = ? WHERE id = ?').run(b.activo ? 1 : 0, id);
    if (!b.activo) {
      // sus leads abiertos sin respuesta vuelven a la bolsa
      for (const l of db.prepare("SELECT id FROM leads WHERE estado='asignado' AND asignado_a=?").all(id)) {
        db.prepare("UPDATE leads SET estado='pendiente', asignado_a=NULL, asignado_at=NULL, vence_at=? WHERE id=?").run(Date.now(), l.id);
        logEvent(l.id, 'liberado', req.user.id, `${u.nombre} fue desactivado`);
      }
      rt.emitir('lead', { id: 0 });
    }
  }
}));

r.post('/admin/usuarios/:id/reset-clave', auth.requireAdmin, h((req) => {
  const id = idParam(req);
  const clave = auth.randomPassword();
  const ok = db.prepare('UPDATE users SET pass_hash = ?, debe_cambiar_pass = 1 WHERE id = ?').run(auth.hashPassword(clave), id).changes;
  if (!ok) throw new ErrorNegocio('No existe.', 404);
  return { clave };
}));

r.get('/admin/config', auth.requireAdmin, h(() => ({ settings: allSettings(), demo: config.demo, webhook: `${config.baseUrl}/webhook` })));

r.put('/admin/config', auth.requireAdmin, h((req) => {
  const b = req.body || {};
  if (b.minutos_respuesta !== undefined) {
    const n = Number(b.minutos_respuesta);
    if (!(n >= 1 && n <= 240)) throw new ErrorNegocio('Minutos de respuesta: entre 1 y 240.');
    setSetting('minutos_respuesta', Math.round(n));
  }
  if (b.dias_titular !== undefined) {
    const n = Number(b.dias_titular);
    if (!(n >= 1 && n <= 365)) throw new ErrorNegocio('Días de titularidad: entre 1 y 365.');
    setSetting('dias_titular', Math.round(n));
  }
  if (b.horario) {
    const hr = b.horario;
    const okHora = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s));
    if (!okHora(hr.desde) || !okHora(hr.hasta)) throw new ErrorNegocio('Horario inválido (HH:MM).');
    const dias = (hr.dias || []).map(Number).filter((d) => d >= 0 && d <= 6);
    setSetting('horario', { activo: !!hr.activo, dias: [...new Set(dias)].sort(), desde: hr.desde, hasta: hr.hasta });
  }
  if (b.zonas) {
    const lista = (b.zonas.lista || []).slice(0, 20).map((z) => ({
      nombre: str(z.nombre, 40),
      prefijos: String(Array.isArray(z.prefijos) ? z.prefijos.join(',') : z.prefijos || '').split(/[,\s]+/).map((p) => p.replace(/\D/g, '')).filter(Boolean).slice(0, 30),
      titular: str(z.titular, 40),
    })).filter((z) => z.nombre && z.prefijos.length);
    setSetting('zonas', { activo: !!b.zonas.activo, lista });
  }
  if (b.bienvenida) setSetting('bienvenida', { activo: !!b.bienvenida.activo, texto: str(b.bienvenida.texto, 1000) });
  if (b.plantilla) {
    setSetting('plantilla', {
      nombre: str(b.plantilla.nombre, 100).replace(/[^a-z0-9_]/g, ''), idioma: str(b.plantilla.idioma, 10) || 'es_AR',
      usa_nombre: !!b.plantilla.usa_nombre, texto: str(b.plantilla.texto, 500),
    });
  }
  rt.emitir('config', {});
}));

// Volver la demostración a su estado inicial
r.post('/admin/demo/reset', auth.requireAdmin, h(() => {
  if (!config.demoMode) throw new ErrorNegocio('Solo disponible en la demostración.', 403);
  const demo = require('./demo');
  demo.vaciar();
  const n = demo.cargarDemo();
  rt.emitir('lead', { id: 0 });
  return { leads: n };
}));

// Simulador de mensajes entrantes (solo en modo demo o si ALLOW_SIMULATOR=1)
r.post('/admin/simular', auth.requireAdmin, h((req) => {
  if (!(config.demo || process.env.ALLOW_SIMULATOR === '1')) throw new ErrorNegocio('El simulador está desactivado en producción.', 403);
  const waId = aWaId(req.body?.telefono);
  if (!/^549\d{10}$/.test(waId)) throw new ErrorNegocio('Teléfono inválido. Usá código de área, ej. 376 4123456.');
  const texto = str(req.body?.texto, 1000);
  if (!texto) throw new ErrorNegocio('Escribí el mensaje del cliente.');
  const lead = engine.procesarEntrante({
    waId, nombre: str(req.body?.nombre, 60) || null,
    msg: { id: `sim-${require('node:crypto').randomUUID()}`, type: 'text', text: { body: texto }, timestamp: String(Math.floor(Date.now() / 1000)) },
  });
  return { lead_id: lead?.id };
}));

module.exports = r;
