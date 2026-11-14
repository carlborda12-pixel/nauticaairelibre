'use strict';
// Motor de leads: alta, asignación, reloj de respuesta, reasignación y cierre.
const config = require('./config');
const { db, tx, getSetting, logEvent } = require('./db');
const catalog = require('./catalog');
const wa = require('./whatsapp');
const rt = require('./realtime');
const { telefonoNacional, zonaDe, formatear } = require('./phone');

const DIA = 864e5;
const VENTANA_24H = DIA;

class ErrorNegocio extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// ---------- Horario laboral ----------
const hhmm = (s) => { const [h, m] = String(s).split(':').map(Number); return ((h || 0) * 60 + (m || 0)) * 60e3; };

/** Suma minutos contando solo dentro del horario laboral (si está activo). */
function vencimiento(desde, minutos, horario = getSetting('horario')) {
  let rem = minutos * 60e3;
  if (!horario?.activo || !horario.dias?.length) return desde + rem;
  const off = config.tzOffsetMin * 60e3;
  const open = hhmm(horario.desde);
  const close = hhmm(horario.hasta);
  if (close <= open) return desde + rem;
  let t = desde;
  for (let i = 0; i < 40; i++) {
    const local = new Date(t + off);
    const dow = local.getUTCDay();
    const mod = t + off - Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
    const laborable = horario.dias.includes(dow);
    if (laborable && mod >= open && mod < close) {
      const disp = close - mod;
      if (rem <= disp) return t + rem;
      rem -= disp; t += disp;
    } else if (laborable && mod < open) {
      t += open - mod;
    } else {
      t += DIA - mod;
    }
  }
  return desde + minutos * 60e3;
}

function enHorario(t = Date.now(), horario = getSetting('horario')) {
  if (!horario?.activo) return true;
  return vencimiento(t, 0.0001, horario) - t < 1000;
}

// ---------- Consultas comunes ----------
const usuario = (id) => (id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null);
const receptores = () => db.prepare("SELECT id FROM users WHERE activo = 1 AND recibe_leads = 1").all().map((u) => u.id);
const admins = () => db.prepare("SELECT id FROM users WHERE activo = 1 AND rol = 'admin'").all().map((u) => u.id);
const leadPorId = (id) => db.prepare('SELECT * FROM leads WHERE id = ?').get(id);

function resumenLead(leadId) {
  return db.prepare(`
    SELECT l.id, c.nombre, c.wa_id, p.nombre AS producto
    FROM leads l JOIN contacts c ON c.id = l.contact_id LEFT JOIN catalogo p ON p.id = l.producto_id
    WHERE l.id = ?`).get(leadId);
}
function tituloLead(leadId) {
  const r = resumenLead(leadId);
  if (!r) return `Lead #${leadId}`;
  return `${r.nombre || formatear(r.wa_id)}${r.producto ? ' · ' + r.producto : ''}`;
}

function avisar(leadId, { push = null, titulo = null, cuerpo = null } = {}) {
  rt.emitir('lead', { id: leadId });
  if (push?.length) {
    rt.push([...new Set(push)], { titulo: titulo || 'Náutica Aire Libre', cuerpo: cuerpo || tituloLead(leadId), url: `/#lead/${leadId}`, tag: `lead-${leadId}` })
      .catch(() => {});
  }
}

// ---------- Contactos ----------
function upsertContacto(waId, nombre) {
  let c = db.prepare('SELECT * FROM contacts WHERE wa_id = ?').get(waId);
  if (!c) {
    const r = db.prepare('INSERT INTO contacts(wa_id,telefono,nombre,created_at) VALUES(?,?,?,?)')
      .run(waId, telefonoNacional(waId), nombre || null, Date.now());
    c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.lastInsertRowid);
  } else if (nombre && !c.nombre) {
    db.prepare('UPDATE contacts SET nombre = ? WHERE id = ?').run(nombre, c.id);
    c.nombre = nombre;
  }
  return c;
}

/** ¿A quién le corresponde un cliente nuevo o que vuelve? */
function destinoInicial(contacto) {
  const dias = Number(getSetting('dias_titular')) || 30;
  if (contacto.titular_id && contacto.ultima_actividad && Date.now() - contacto.ultima_actividad < dias * DIA) {
    const u = usuario(contacto.titular_id);
    if (u?.activo) return { user: u, motivo: 'titular' };
  }
  const zona = zonaDe(contacto.wa_id, getSetting('zonas'));
  if (zona?.titular) {
    const u = db.prepare('SELECT * FROM users WHERE activo = 1 AND lower(nombre) = lower(?)').get(zona.titular);
    if (u) return { user: u, motivo: `zona ${zona.nombre}` };
  }
  return null;
}

function crearLead(contacto, texto, referral) {
  const det = catalog.detectar(texto, referral);
  const now = Date.now();
  const minutos = Number(getSetting('minutos_respuesta')) || 20;
  const destino = destinoInicial(contacto);
  const r = db.prepare(`INSERT INTO leads(contact_id,producto_id,origen,referral,estado,motivo_asignacion,asignado_a,asignado_at,vence_at,created_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    contacto.id, det.producto?.id ?? null, det.origen, referral ? JSON.stringify(referral) : null,
    destino ? 'asignado' : 'pendiente', destino?.motivo ?? null, destino?.user.id ?? null,
    destino ? now : null, vencimiento(now, minutos), now,
  );
  const id = Number(r.lastInsertRowid);
  logEvent(id, 'creado', null, JSON.stringify({ origen: det.origen, producto: det.producto?.nombre || null, deteccion: det.via }));
  if (destino) logEvent(id, 'asignado', destino.user.id, destino.motivo);
  return { id, destino };
}

// ---------- Mensajes entrantes ----------
function procesarEntrante({ waId, nombre, msg }) {
  if (msg.id && db.prepare('SELECT 1 FROM messages WHERE wa_msg_id = ?').get(msg.id)) return null; // duplicado (Meta reintenta)
  const { tipo, cuerpo, media } = wa.contenido(msg);
  if (tipo === 'reaction') return null;
  const ts = msg.timestamp ? Number(msg.timestamp) * 1000 : Date.now();

  const res = tx(() => {
    const contacto = upsertContacto(waId, nombre);
    let lead = db.prepare("SELECT * FROM leads WHERE contact_id = ? AND estado != 'cerrado' ORDER BY id DESC LIMIT 1").get(contacto.id);
    let nuevo = null;
    if (!lead) {
      nuevo = crearLead(contacto, cuerpo, msg.referral || null);
      lead = leadPorId(nuevo.id);
    }
    db.prepare('INSERT INTO messages(lead_id,direccion,tipo,cuerpo,media_id,wa_msg_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(lead.id, 'in', tipo, cuerpo, media, msg.id || null, ts);
    db.prepare('UPDATE leads SET ultimo_in_at = ?, no_leidos = no_leidos + 1 WHERE id = ?').run(ts, lead.id);
    return { lead: leadPorId(lead.id), nuevo };
  });

  const { lead, nuevo } = res;
  const preview = tipo === 'text' ? cuerpo.slice(0, 120) : `[${tipo}] ${cuerpo || ''}`.trim();
  if (nuevo && lead.estado === 'pendiente') {
    avisar(lead.id, { push: receptores(), titulo: '🛥️ Nueva consulta — tomala', cuerpo: `${tituloLead(lead.id)}\n${preview}` });
  } else if (nuevo) {
    avisar(lead.id, { push: [lead.asignado_a], titulo: `🛥️ Consulta para vos (${lead.motivo_asignacion})`, cuerpo: `${tituloLead(lead.id)}\n${preview}` });
  } else {
    const destinatarios = lead.estado === 'asignado' ? [lead.asignado_a] : receptores();
    avisar(lead.id, { push: destinatarios, titulo: `💬 ${tituloLead(lead.id)}`, cuerpo: preview });
  }

  if (nuevo) bienvenida(lead).catch((e) => console.error('[bienvenida]', e.message));
  return lead;
}

async function bienvenida(lead) {
  const b = getSetting('bienvenida');
  if (!b?.activo || !b.texto?.trim()) return;
  const c = db.prepare('SELECT wa_id FROM contacts WHERE id = ?').get(lead.contact_id);
  const r = await wa.enviarTexto(c.wa_id, b.texto.trim());
  db.prepare('INSERT INTO messages(lead_id,direccion,tipo,cuerpo,wa_msg_id,estado,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(lead.id, 'out', 'auto', b.texto.trim(), r.id, r.simulado ? 'simulado' : 'sent', Date.now());
  rt.emitir('lead', { id: lead.id });
}

/** Mensaje escrito desde la app del celular con el mismo número (modo coexistencia). */
function procesarEco({ waId, msg }) {
  if (msg.id && db.prepare('SELECT 1 FROM messages WHERE wa_msg_id = ?').get(msg.id)) return;
  const c = db.prepare('SELECT * FROM contacts WHERE wa_id = ?').get(waId);
  if (!c) return;
  const lead = db.prepare("SELECT * FROM leads WHERE contact_id = ? AND estado != 'cerrado' ORDER BY id DESC LIMIT 1").get(c.id);
  if (!lead) return;
  const { tipo, cuerpo, media } = wa.contenido(msg);
  const now = Date.now();
  db.prepare('INSERT INTO messages(lead_id,direccion,tipo,cuerpo,media_id,wa_msg_id,estado,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(lead.id, 'out', tipo, cuerpo, media, msg.id || null, 'celular', now);
  db.prepare('UPDATE leads SET ultimo_out_at = ?, primera_respuesta_at = COALESCE(primera_respuesta_at, ?), vence_at = CASE WHEN primera_respuesta_at IS NULL THEN NULL ELSE vence_at END WHERE id = ?')
    .run(now, now, lead.id);
  logEvent(lead.id, 'respuesta_celular', null, 'Respondido desde la app del celular (sin vendedor identificado)');
  rt.emitir('lead', { id: lead.id });
}

const ORDEN_ESTADO = { simulado: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
function procesarEstado({ waMsgId, status, error }) {
  const m = db.prepare('SELECT id, lead_id, estado FROM messages WHERE wa_msg_id = ?').get(waMsgId);
  if (!m) return;
  if (status !== 'failed' && (ORDEN_ESTADO[m.estado] ?? -1) >= (ORDEN_ESTADO[status] ?? 0)) return;
  db.prepare('UPDATE messages SET estado = ?, error = ? WHERE id = ?').run(status, error, m.id);
  rt.emitir('mensaje', { lead: m.lead_id });
}

// ---------- Permisos ----------
function puedeVer(user, lead) {
  if (user.rol === 'admin') return true;
  if (lead.estado === 'pendiente') return true;
  return lead.asignado_a === user.id;
}
function exigirVer(user, lead) {
  if (!lead) throw new ErrorNegocio('No existe ese lead.', 404);
  if (!puedeVer(user, lead)) throw new ErrorNegocio('Este cliente lo está atendiendo otro vendedor.', 403);
}

// ---------- Acciones ----------
function tomar(leadId, user) {
  const minutos = Number(getSetting('minutos_respuesta')) || 20;
  const now = Date.now();
  const r = db.prepare(`UPDATE leads SET estado='asignado', asignado_a=?, asignado_at=?, motivo_asignacion='tomado',
                        vence_at = CASE WHEN primera_respuesta_at IS NULL THEN ? ELSE NULL END, alerta_pool_enviada=0
                        WHERE id=? AND estado='pendiente'`).run(user.id, now, vencimiento(now, minutos), leadId);
  if (r.changes === 0) {
    const l = leadPorId(leadId);
    if (!l) throw new ErrorNegocio('No existe ese lead.', 404);
    const quien = usuario(l.asignado_a)?.nombre;
    throw new ErrorNegocio(quien ? `Ya lo tomó ${quien}.` : 'Este lead ya no está disponible.', 409);
  }
  logEvent(leadId, 'tomado', user.id);
  avisar(leadId);
  return leadPorId(leadId);
}

function liberar(leadId, user, motivo = 'liberado') {
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (lead.estado !== 'asignado') throw new ErrorNegocio('El lead no está asignado.');
  if (user.rol !== 'admin' && lead.asignado_a !== user.id) throw new ErrorNegocio('No es tuyo.', 403);
  const minutos = Number(getSetting('minutos_respuesta')) || 20;
  db.prepare("UPDATE leads SET estado='pendiente', asignado_a=NULL, asignado_at=NULL, motivo_asignacion=NULL, vence_at=?, alerta_pool_enviada=0 WHERE id=?")
    .run(vencimiento(Date.now(), minutos), leadId);
  logEvent(leadId, motivo, user.id);
  avisar(leadId, { push: receptores().filter((id) => id !== user.id), titulo: '🔄 Consulta liberada — tomala' });
}

function reasignar(leadId, admin, destinoId) {
  const lead = leadPorId(leadId);
  if (!lead) throw new ErrorNegocio('No existe ese lead.', 404);
  if (lead.estado === 'cerrado') throw new ErrorNegocio('El lead está cerrado.');
  const dest = usuario(destinoId);
  if (!dest?.activo) throw new ErrorNegocio('Usuario inválido.');
  const minutos = Number(getSetting('minutos_respuesta')) || 20;
  const now = Date.now();
  db.prepare(`UPDATE leads SET estado='asignado', asignado_a=?, asignado_at=?, motivo_asignacion='reasignado',
              vence_at = CASE WHEN primera_respuesta_at IS NULL THEN ? ELSE NULL END WHERE id=?`)
    .run(dest.id, now, vencimiento(now, minutos), leadId);
  if (lead.primera_respuesta_at) {
    db.prepare('UPDATE contacts SET titular_id=?, ultima_actividad=? WHERE id=?').run(dest.id, now, lead.contact_id);
  }
  logEvent(leadId, 'reasignado', admin.id, `a ${dest.nombre}`);
  avisar(leadId, { push: [dest.id], titulo: `📌 ${admin.nombre} te asignó una consulta` });
}

async function enviarMensaje(leadId, user, texto) {
  texto = String(texto || '').trim();
  if (!texto) throw new ErrorNegocio('El mensaje está vacío.');
  if (texto.length > 4096) throw new ErrorNegocio('Máximo 4096 caracteres.');
  let lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (lead.estado === 'cerrado') throw new ErrorNegocio('El lead está cerrado. Si el cliente vuelve a escribir se abre uno nuevo.');
  if (!lead.ultimo_in_at || Date.now() - lead.ultimo_in_at > VENTANA_24H) {
    throw new ErrorNegocio('Pasaron más de 24 h desde el último mensaje del cliente: WhatsApp solo permite escribirle con una plantilla aprobada.', 422);
  }
  // El primero que contesta se lo queda
  if (lead.estado === 'pendiente') lead = tomar(leadId, user);

  const c = db.prepare('SELECT wa_id FROM contacts WHERE id = ?').get(lead.contact_id);
  let r;
  try { r = await wa.enviarTexto(c.wa_id, texto); }
  catch (e) {
    if (e.code === wa.ERROR_VENTANA) throw new ErrorNegocio('WhatsApp rechazó el mensaje: la ventana de 24 h está cerrada.', 422);
    throw new ErrorNegocio(`WhatsApp no aceptó el mensaje: ${e.message}`, 502);
  }
  registrarSalida(lead, user, texto, r);
  return leadPorId(leadId);
}

async function enviarPlantilla(leadId, user) {
  const p = getSetting('plantilla');
  if (!p?.nombre) throw new ErrorNegocio('No hay una plantilla configurada (Configuración → Plantilla de seguimiento).', 422);
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (user.rol !== 'admin' && lead.asignado_a !== user.id) throw new ErrorNegocio('Tomá el lead primero.', 403);
  const c = db.prepare('SELECT wa_id, nombre FROM contacts WHERE id = ?').get(lead.contact_id);
  const vars = p.usa_nombre ? [c.nombre || 'cliente'] : [];
  let r;
  try { r = await wa.enviarPlantilla(c.wa_id, p.nombre, p.idioma || 'es_AR', vars); }
  catch (e) { throw new ErrorNegocio(`WhatsApp no aceptó la plantilla: ${e.message}`, 502); }
  registrarSalida(lead, user, `[Plantilla: ${p.nombre}]${p.texto ? ' ' + p.texto : ''}`, r, 'template');
  return leadPorId(leadId);
}

function registrarSalida(lead, user, texto, r, tipo = 'text') {
  const now = Date.now();
  tx(() => {
    db.prepare('INSERT INTO messages(lead_id,direccion,user_id,tipo,cuerpo,wa_msg_id,estado,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(lead.id, 'out', user.id, tipo, texto, r.id || null, r.simulado ? 'simulado' : 'sent', now);
    const primera = !lead.primera_respuesta_at;
    db.prepare(`UPDATE leads SET ultimo_out_at=?, no_leidos=0,
                primera_respuesta_at = COALESCE(primera_respuesta_at, ?),
                primera_respuesta_por = COALESCE(primera_respuesta_por, ?),
                vence_at = NULL WHERE id=?`).run(now, now, user.id, lead.id);
    if (primera) logEvent(lead.id, 'primera_respuesta', user.id, String(Math.round((now - (lead.asignado_at || lead.created_at)) / 60e3)));
    // Quien atiende pasa a ser titular del cliente (se renuevan los días)
    const l = leadPorId(lead.id);
    if (l.asignado_a) db.prepare('UPDATE contacts SET titular_id=?, ultima_actividad=? WHERE id=?').run(l.asignado_a, now, l.contact_id);
  });
  avisar(lead.id);
}

function nota(leadId, user, texto) {
  texto = String(texto || '').trim();
  if (!texto) throw new ErrorNegocio('La nota está vacía.');
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  db.prepare('INSERT INTO messages(lead_id,direccion,user_id,tipo,cuerpo,created_at) VALUES(?,?,?,?,?,?)')
    .run(leadId, 'nota', user.id, 'text', texto.slice(0, 4000), Date.now());
  avisar(leadId);
}

function actualizar(leadId, user, cambios) {
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (user.rol !== 'admin' && lead.asignado_a !== user.id) throw new ErrorNegocio('Tomá el lead primero.', 403);
  const now = Date.now();
  if (cambios.etapa !== undefined) {
    if (!catalog.ETAPAS.includes(cambios.etapa)) throw new ErrorNegocio('Etapa inválida.');
    db.prepare('UPDATE leads SET etapa=? WHERE id=?').run(cambios.etapa, leadId);
    logEvent(leadId, 'etapa', user.id, cambios.etapa);
  }
  if (cambios.producto_id !== undefined) {
    const p = cambios.producto_id ? db.prepare('SELECT id, nombre FROM catalogo WHERE id=?').get(cambios.producto_id) : null;
    if (cambios.producto_id && !p) throw new ErrorNegocio('Producto inválido.');
    db.prepare('UPDATE leads SET producto_id=? WHERE id=?').run(p?.id ?? null, leadId);
    logEvent(leadId, 'producto', user.id, p?.nombre || '—');
  }
  if (cambios.origen !== undefined) {
    if (!catalog.ORIGENES_TODOS.includes(cambios.origen) && cambios.origen !== 'Publicación Meta') throw new ErrorNegocio('Origen inválido.');
    db.prepare('UPDATE leads SET origen=? WHERE id=?').run(cambios.origen, leadId);
  }
  for (const campo of ['nombre', 'localidad', 'provincia']) {
    if (cambios[campo] !== undefined) {
      db.prepare(`UPDATE contacts SET ${campo}=? WHERE id=?`).run(String(cambios[campo]).trim().slice(0, 120) || null, lead.contact_id);
    }
  }
  if (lead.asignado_a) db.prepare('UPDATE contacts SET ultima_actividad=? WHERE id=? AND titular_id=?').run(now, lead.contact_id, lead.asignado_a);
  avisar(leadId);
}

function cerrar(leadId, user, resultado, monto) {
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (lead.estado === 'cerrado') throw new ErrorNegocio('Ya está cerrado.');
  if (user.rol !== 'admin' && lead.asignado_a !== user.id) throw new ErrorNegocio('Tomá el lead primero.', 403);
  if (!['vendido', 'perdido'].includes(resultado)) throw new ErrorNegocio('Resultado inválido.');
  const m = resultado === 'vendido' ? Number(monto) : null;
  if (resultado === 'vendido' && !(m > 0)) throw new ErrorNegocio('Indicá el monto de la venta en USD.');
  const now = Date.now();
  db.prepare("UPDATE leads SET estado='cerrado', resultado=?, monto_usd=?, cerrado_at=?, vence_at=NULL, no_leidos=0 WHERE id=?")
    .run(resultado, m, now, leadId);
  if (resultado === 'vendido') db.prepare('UPDATE contacts SET vendido=1, ultima_actividad=? WHERE id=?').run(now, lead.contact_id);
  logEvent(leadId, resultado, user.id, m ? `USD ${m}` : null);
  avisar(leadId, { push: admins().filter((id) => id !== user.id), titulo: resultado === 'vendido' ? `🎉 Venta de ${user.nombre}` : null, cuerpo: resultado === 'vendido' ? `${tituloLead(leadId)} — USD ${m.toLocaleString('es-AR')}` : null });
}

function reabrir(leadId, user) {
  const lead = leadPorId(leadId);
  exigirVer(user, lead);
  if (lead.estado !== 'cerrado') throw new ErrorNegocio('No está cerrado.');
  const abierto = db.prepare("SELECT id FROM leads WHERE contact_id=? AND estado!='cerrado'").get(lead.contact_id);
  if (abierto) throw new ErrorNegocio(`Ese cliente ya tiene otro lead abierto (#${abierto.id}).`);
  db.prepare("UPDATE leads SET estado=?, resultado=NULL, monto_usd=NULL, cerrado_at=NULL WHERE id=?")
    .run(lead.asignado_a ? 'asignado' : 'pendiente', leadId);
  logEvent(leadId, 'reabierto', user.id);
  avisar(leadId);
}

function marcarVisto(leadId, user) {
  const lead = leadPorId(leadId);
  if (!lead || lead.no_leidos === 0) return;
  // Solo el vendedor asignado "lee" (y el cliente ve el tilde azul recién ahí).
  // Si gerencia mira o un vendedor curiosea la bolsa, sigue figurando como no leído.
  if (lead.estado !== 'asignado' || lead.asignado_a !== user.id) return;
  db.prepare('UPDATE leads SET no_leidos=0 WHERE id=?').run(leadId);
  const last = db.prepare("SELECT wa_msg_id FROM messages WHERE lead_id=? AND direccion='in' AND wa_msg_id IS NOT NULL ORDER BY id DESC LIMIT 1").get(leadId);
  if (last) wa.marcarLeido(last.wa_msg_id);
  rt.emitir('lead', { id: leadId });
}

// ---------- Reloj: corre cada 30 s ----------
function tick(now = Date.now()) {
  const minutos = Number(getSetting('minutos_respuesta')) || 20;

  // 1) Asignados que no respondieron a tiempo -> vuelven a la bolsa
  const vencidos = db.prepare("SELECT * FROM leads WHERE estado='asignado' AND primera_respuesta_at IS NULL AND vence_at IS NOT NULL AND vence_at <= ?").all(now);
  for (const l of vencidos) {
    const prev = usuario(l.asignado_a);
    const r = db.prepare("UPDATE leads SET estado='pendiente', asignado_a=NULL, asignado_at=NULL, motivo_asignacion=NULL, vence_at=?, alerta_pool_enviada=0 WHERE id=? AND estado='asignado' AND primera_respuesta_at IS NULL")
      .run(vencimiento(now, minutos), l.id);
    if (!r.changes) continue;
    logEvent(l.id, 'liberado_timeout', prev?.id ?? null, `${prev?.nombre || '?'} no respondió en ${minutos} min`);
    avisar(l.id, { push: receptores().filter((id) => id !== prev?.id), titulo: `⏰ Sin respuesta de ${prev?.nombre || 'vendedor'} — tomala`, cuerpo: tituloLead(l.id) });
    rt.push(admins(), { titulo: `⏰ ${prev?.nombre || 'Un vendedor'} no respondió en ${minutos} min`, cuerpo: `${tituloLead(l.id)} volvió a la bolsa.`, url: `/#lead/${l.id}`, tag: `alerta-${l.id}` }).catch(() => {});
  }

  // 2) Consultas que nadie tomó -> alerta a gerencia (una vez)
  const sinTomar = db.prepare("SELECT * FROM leads WHERE estado='pendiente' AND alerta_pool_enviada=0 AND vence_at IS NOT NULL AND vence_at <= ?").all(now);
  for (const l of sinTomar) {
    db.prepare('UPDATE leads SET alerta_pool_enviada=1 WHERE id=?').run(l.id);
    logEvent(l.id, 'alerta_gerencia', null, `Nadie la tomó en ${minutos} min`);
    rt.push(admins(), { titulo: `🚨 Consulta sin atender hace ${minutos} min`, cuerpo: tituloLead(l.id), url: `/#lead/${l.id}`, tag: `alerta-${l.id}` }).catch(() => {});
    rt.emitir('lead', { id: l.id });
  }
  return { liberados: vencidos.length, alertas: sinTomar.length };
}

let timer = null;
function iniciarReloj() {
  if (timer) return;
  timer = setInterval(() => { try { tick(); } catch (e) { console.error('[reloj]', e); } }, 30e3);
  timer.unref?.();
}

module.exports = {
  ErrorNegocio, vencimiento, enHorario, procesarEntrante, procesarEco, procesarEstado,
  puedeVer, exigirVer, tomar, liberar, reasignar, enviarMensaje, enviarPlantilla, nota, actualizar,
  cerrar, reabrir, marcarVisto, tick, iniciarReloj, leadPorId, receptores, admins,
};
