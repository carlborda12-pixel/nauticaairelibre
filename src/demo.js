'use strict';
// Datos de ejemplo (últimas 2 semanas) para mostrar el sistema. Solo en modo demo.
const crypto = require('node:crypto');
const { db, tx, setSetting } = require('./db');
const engine = require('./engine');

const TABLAS = ['messages', 'events', 'leads', 'contacts', 'push_subs'];

function vaciar() {
  tx(() => { for (const t of TABLAS) db.exec(`DELETE FROM ${t}`); });
}

function cargarDemo() {
  const U = Object.fromEntries(db.prepare('SELECT id, usuario FROM users').all().map((u) => [u.usuario, u.id]));
  const prod = (nombre) => db.prepare('SELECT * FROM catalogo WHERE nombre = ?').get(nombre);
  const MIN = 60e3; const H = 3600e3; const D = 864e5;
  let seq = Date.now();

  const nombres = ['Martín Ríos', 'Lucía Benítez', 'Diego Fernández', 'Carla Sosa', 'Raúl Giménez', 'Sofía Acosta', 'Pablo Romero',
    'Valeria Duarte', 'Hernán Ojeda', 'Natalia Vera', 'Gustavo Leiva', 'Romina Cabral', 'Facundo Ibarra', 'Mariela Paz', 'Sergio Molina',
    'Andrea Ramírez', 'Esteban Kowalski', 'Julieta Pereyra', 'Oscar Godoy', 'Paula Medina', 'Ramiro Núñez', 'Silvia Franco'];
  const areas = ['376', '376', '362', '351', '341', '11', '3755', '379', '387', '3743', '362', '370'];
  const productos = ['GEUNA 540 FULL', 'ECLIPSE 19 SS CON Y SIN BAÑO - FULL', 'FISHING 6.0', 'BERMUDA 180 SPORT', 'G1 170', 'ECLIPSE 21 SS FULL',
    'GEUNA 165 VERSION FULL', 'PRO FISHING', 'ECLIPSE 17 SS ESTANDAR', 'MERCURY 115 ELPT 4S 4 T', 'HIDEA EF 40 FEST 4 T EFI', 'BERMUDA SAFARI 550 OPEN'];
  const origenes = ['IG', 'IGH', 'IGH', 'FB', 'WEB', 'ML', 'IG', 'QR'];
  const respuestas = ['Hola! Gracias por escribir. Te paso precio y fotos 👇', '¡Buenas! Sí, la tenemos disponible. ¿Para cuántas personas la buscás?',
    'Hola, ¿cómo estás? Te envío la ficha técnica. ¿Tenés usado para entregar?', 'Hola! Tenemos financiación en cuotas. ¿Querés que te arme un presupuesto?'];

  function crear({ diasAtras, horaLocal, area, nombre, producto, origen, texto }) {
    const base = new Date(Date.now() - diasAtras * D);
    base.setUTCHours(horaLocal + 3, crypto.randomInt(60), 0, 0);
    const ts = Math.min(base.getTime(), Date.now() - 5 * MIN);
    const waId = `549${area}${String(4000000 + crypto.randomInt(5999999)).slice(0, 10 - area.length)}`;
    const p = producto && prod(producto);
    const body = texto || (p ? `Hola! Quiero información sobre: ${p.nombre} (ref ${p.codigo}-${origen})` : 'Hola, buenas tardes. Quería consultar precios');
    const lead = engine.procesarEntrante({ waId, nombre, msg: { id: `demo-in-${++seq}`, type: 'text', text: { body }, timestamp: String(Math.floor(ts / 1000)) } });
    db.prepare('UPDATE leads SET created_at=?, asignado_at=CASE WHEN asignado_at IS NOT NULL THEN ? END, vence_at=? WHERE id=?').run(ts, ts, ts + 20 * MIN, lead.id);
    db.prepare("UPDATE events SET created_at=? WHERE lead_id=?").run(ts, lead.id);
    db.prepare('UPDATE contacts SET created_at=? WHERE wa_id=?').run(ts, waId);
    return { lead: engine.leadPorId(lead.id), ts };
  }

  function responder(lead, ts, usuario, demoraMin, texto) {
    const t = ts + demoraMin * MIN;
    const uid = U[usuario];
    if (lead.estado === 'pendiente') {
      db.prepare("UPDATE leads SET estado='asignado', asignado_a=?, asignado_at=?, motivo_asignacion='tomado' WHERE id=?").run(uid, t - MIN, lead.id);
      db.prepare('INSERT INTO events(lead_id,tipo,user_id,created_at) VALUES(?,?,?,?)').run(lead.id, 'tomado', uid, t - MIN);
    }
    db.prepare("INSERT INTO messages(lead_id,direccion,user_id,tipo,cuerpo,estado,created_at) VALUES(?,?,?,?,?,?,?)").run(lead.id, 'out', uid, 'text', texto, 'read', t);
    db.prepare('UPDATE leads SET ultimo_out_at=?, primera_respuesta_at=COALESCE(primera_respuesta_at,?), primera_respuesta_por=COALESCE(primera_respuesta_por,?), vence_at=NULL, no_leidos=0 WHERE id=?').run(t, t, uid, lead.id);
    db.prepare('INSERT INTO events(lead_id,tipo,user_id,detalle,created_at) VALUES(?,?,?,?,?)').run(lead.id, 'primera_respuesta', uid, String(demoraMin), t);
    db.prepare('UPDATE contacts SET titular_id=?, ultima_actividad=? WHERE id=?').run(uid, t, lead.contact_id);
    return t;
  }

  function cliente(lead, t, texto) {
    db.prepare("INSERT INTO messages(lead_id,direccion,tipo,cuerpo,created_at) VALUES(?,?,?,?,?)").run(lead.id, 'in', 'text', texto, t);
    db.prepare('UPDATE leads SET ultimo_in_at=? WHERE id=?').run(t, lead.id);
  }

  const vendedores = ['juanchi', 'jorge', 'cristian'];
  for (let i = 0; i < 34; i++) {
    const diasAtras = 13 - Math.floor(i / 2.6);
    const { lead, ts } = crear({
      diasAtras, horaLocal: 9 + (i * 5) % 11, area: areas[i % areas.length], nombre: nombres[i % nombres.length],
      producto: i % 7 === 3 ? null : productos[(i * 7) % productos.length], origen: origenes[i % origenes.length],
    });
    const vendedor = lead.asignado_a ? db.prepare('SELECT usuario FROM users WHERE id=?').get(lead.asignado_a).usuario : vendedores[(i * 2) % 3];
    const demora = [3, 6, 12, 2, 25, 8, 4, 15][i % 8];
    if (i % 9 === 5) {
      // se le venció el tiempo al titular de zona y lo tomó otro
      db.prepare('INSERT INTO events(lead_id,tipo,user_id,detalle,created_at) VALUES(?,?,?,?,?)').run(lead.id, 'liberado_timeout', lead.asignado_a || U.jorge, 'no respondió en 20 min', ts + 20 * MIN);
      db.prepare("UPDATE leads SET estado='pendiente', asignado_a=NULL WHERE id=?").run(lead.id);
      const t = responder(engine.leadPorId(lead.id), ts, 'cristian', 24, respuestas[i % 4]);
      cliente(engine.leadPorId(lead.id), t + 10 * MIN, '¿Tienen financiación?');
      continue;
    }
    const t = responder(lead, ts, vendedor, demora, respuestas[i % 4]);
    cliente(lead, t + 7 * MIN, ['¿Qué precio tiene con motor?', 'Somos 4, para pesca en el río', 'Tengo una lancha usada para entregar', '¿Hacen envíos a Corrientes?'][i % 4]);
    if (i % 3 === 0) db.prepare('UPDATE leads SET etapa=? WHERE id=?').run('Presupuesto enviado', lead.id);
    if (diasAtras > 3 && i % 4 === 1) {
      const monto = [18500, 24900, 12800, 31500, 9700][i % 5];
      db.prepare("UPDATE leads SET estado='cerrado', resultado='vendido', monto_usd=?, cerrado_at=? WHERE id=?").run(monto, t + 2 * D, lead.id);
      db.prepare('UPDATE contacts SET vendido=1 WHERE id=?').run(lead.contact_id);
      db.prepare('INSERT INTO events(lead_id,tipo,user_id,detalle,created_at) VALUES(?,?,?,?,?)').run(lead.id, 'vendido', U[vendedor], `USD ${monto}`, t + 2 * D);
    } else if (diasAtras > 5 && i % 5 === 2) {
      db.prepare("UPDATE leads SET estado='cerrado', resultado='perdido', cerrado_at=? WHERE id=?").run(t + D, lead.id);
      db.prepare('INSERT INTO events(lead_id,tipo,user_id,created_at) VALUES(?,?,?,?)').run(lead.id, 'perdido', U[vendedor], t + D);
    }
  }

  // Unas consultas de hoy, todavía abiertas
  const hoy = Date.now();
  const n1 = engine.procesarEntrante({ waId: '5493515551234', nombre: 'Federico Luna', msg: { id: 'demo-hoy-1', type: 'text', text: { body: `Hola! Quiero información sobre: GEUNA 540 FULL (ref ${prod('GEUNA 540 FULL').codigo}-IGH)` }, timestamp: String(Math.floor((hoy - 6 * MIN) / 1000)) } });
  db.prepare('UPDATE leads SET created_at=?, vence_at=? WHERE id=?').run(hoy - 6 * MIN, hoy + 14 * MIN, n1.id);
  const n2 = engine.procesarEntrante({ waId: '5491144448888', nombre: 'Laura Quiroga', msg: { id: 'demo-hoy-2', type: 'text', text: { body: 'Buenas! precio de la eclipse 19 con motor 115?' }, timestamp: String(Math.floor((hoy - 24 * MIN) / 1000)) } });
  db.prepare('UPDATE leads SET created_at=?, vence_at=? WHERE id=?').run(hoy - 24 * MIN, hoy - 4 * MIN, n2.id);
  const n3 = engine.procesarEntrante({ waId: '5493764512345', nombre: 'Ricardo Benítez', msg: { id: 'demo-hoy-3', type: 'text', text: { body: `Hola! Quiero información sobre: FISHING 6.0 (ref ${prod('FISHING 6.0').codigo}-FB)` }, timestamp: String(Math.floor((hoy - 3 * MIN) / 1000)) } });
  db.prepare('UPDATE leads SET created_at=?, asignado_at=?, vence_at=? WHERE id=?').run(hoy - 3 * MIN, hoy - 3 * MIN, hoy + 17 * MIN, n3.id);

  // En la demo el reloj es corto y corre a toda hora, para poder verlo funcionar
  setSetting('minutos_respuesta', 3);
  setSetting('horario', { activo: false, dias: [1, 2, 3, 4, 5, 6], desde: '08:00', hasta: '20:00' });
  return db.prepare('SELECT COUNT(*) n FROM leads').get().n;
}

module.exports = { cargarDemo, vaciar };
