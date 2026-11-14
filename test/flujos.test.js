'use strict';
// Pruebas de los flujos principales. Corre con: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nal-test-'));
process.env.DATA_DIR = dir;
process.env.WA_APP_SECRET = 'secreto-de-prueba';
process.env.WA_VERIFY_TOKEN = 'verif-123';
process.env.SESSION_SECRET = 'test';

const { db, setSetting } = require('../src/db');
const auth = require('../src/auth');
auth.seedUsers();
const engine = require('../src/engine');
const catalog = require('../src/catalog');
const { metricas } = require('../src/metrics');
const app = require('../src/server');

setSetting('horario', { activo: false, dias: [], desde: '08:00', hasta: '20:00' });
const U = (usuario) => db.prepare('SELECT * FROM users WHERE usuario = ?').get(usuario);
let n = 0;
const entra = (waId, texto, nombre = null) => engine.procesarEntrante({
  waId, nombre, msg: { id: `t-${++n}`, type: 'text', text: { body: texto }, timestamp: String(Math.floor(Date.now() / 1000)) },
});
const MIN = 60e3;

test('detecta producto y origen desde el link prellenado', () => {
  const p = db.prepare("SELECT * FROM catalogo WHERE nombre = 'GEUNA 540 FULL'").get();
  const texto = catalog.textoPrellenado(p, 'IGH');
  assert.match(texto, /\(ref C\d+-IGH\)$/);
  const d = catalog.detectar(texto, null);
  assert.equal(d.producto.nombre, 'GEUNA 540 FULL');
  assert.equal(d.origen, 'Instagram historia');
  assert.equal(d.via, 'ref');
});

test('detecta producto por nombre cuando el cliente escribe a mano', () => {
  assert.equal(catalog.detectar('hola info de la geuna 540 full por favor', null).producto.nombre, 'GEUNA 540 FULL');
  assert.match(catalog.detectar('precio eclipse 19?', null).producto.nombre, /^ECLIPSE 19/);
  assert.equal(catalog.detectar('hola buenas tardes', null).producto, null);
  const ad = catalog.detectar('Hola!', { source_type: 'ad', headline: 'Bermuda 180 Sport en oferta' });
  assert.equal(ad.origen, 'Anuncio Meta');
  assert.equal(ad.producto.nombre, 'BERMUDA 180 SPORT');
});

test('lead de zona neutral cae a la bolsa; el primero que toma se lo queda', () => {
  const lead = entra('5493514111111', 'Hola, info de la ECLIPSE 21 SR (ref C35-IG)', 'Ana Córdoba');
  assert.equal(lead.estado, 'pendiente');
  engine.tomar(lead.id, U('cristian'));
  assert.throws(() => engine.tomar(lead.id, U('juanchi')), /Ya lo tomó Cristian/);
  // Juanchi no puede ver el chat de Cristian
  assert.throws(() => engine.exigirVer(U('juanchi'), engine.leadPorId(lead.id)), /otro vendedor/);
});

test('si el que tomó no responde en 20 min, vuelve a la bolsa', () => {
  const lead = db.prepare("SELECT l.* FROM leads l JOIN contacts c ON c.id=l.contact_id WHERE c.wa_id='5493514111111'").get();
  assert.equal(engine.tick(Date.now() + 19 * MIN).liberados, 0);
  assert.equal(engine.tick(Date.now() + 21 * MIN).liberados, 1);
  const l = engine.leadPorId(lead.id);
  assert.equal(l.estado, 'pendiente');
  assert.equal(l.asignado_a, null);
  const ev = db.prepare("SELECT * FROM events WHERE lead_id=? AND tipo='liberado_timeout'").get(lead.id);
  assert.match(ev.detalle, /Cristian no respondió/);
});

test('responder desde la bolsa toma el lead y deja al vendedor como titular', async () => {
  const lead = db.prepare("SELECT l.* FROM leads l JOIN contacts c ON c.id=l.contact_id WHERE c.wa_id='5493514111111'").get();
  await engine.enviarMensaje(lead.id, U('juanchi'), 'Hola Ana! Te paso precio y fotos.');
  const l = engine.leadPorId(lead.id);
  assert.equal(l.estado, 'asignado');
  assert.equal(l.asignado_a, U('juanchi').id);
  assert.equal(l.primera_respuesta_por, U('juanchi').id);
  assert.equal(l.vence_at, null);
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(l.contact_id);
  assert.equal(c.titular_id, U('juanchi').id);
  // ya respondió: el reloj no lo libera
  assert.equal(engine.tick(Date.now() + 60 * MIN).liberados, 0);
});

test('venta cerrada; si el cliente vuelve a escribir, va directo a su titular', () => {
  const lead = db.prepare("SELECT l.* FROM leads l JOIN contacts c ON c.id=l.contact_id WHERE c.wa_id='5493514111111'").get();
  assert.throws(() => engine.cerrar(lead.id, U('juanchi'), 'vendido', 0), /monto/);
  engine.cerrar(lead.id, U('juanchi'), 'vendido', 18500);
  const nuevo = entra('5493514111111', 'Hola Juanchi, consulta por el service');
  assert.notEqual(nuevo.id, lead.id);
  assert.equal(nuevo.estado, 'asignado');
  assert.equal(nuevo.motivo_asignacion, 'titular');
  assert.equal(nuevo.asignado_a, U('juanchi').id);
});

test('cliente de Posadas (376) va al titular de zona; si no responde, a la bolsa', () => {
  const lead = entra('5493764123456', 'Hola quiero info del G1 165');
  assert.equal(lead.estado, 'asignado');
  assert.equal(lead.asignado_a, U('jorge').id);
  assert.equal(lead.motivo_asignacion, 'zona Posadas');
  engine.tick(Date.now() + 25 * MIN);
  assert.equal(engine.leadPorId(lead.id).estado, 'pendiente');
});

test('si nadie toma la consulta en 20 min, se alerta a gerencia una sola vez', () => {
  const lead = entra('5491155554444', 'Hola');
  assert.equal(lead.estado, 'pendiente');
  const t = Date.now() + 21 * MIN;
  const a1 = engine.tick(t).alertas;
  const a2 = engine.tick(t + MIN).alertas;
  assert.ok(a1 >= 1);
  assert.equal(a2, 0);
  assert.ok(db.prepare("SELECT 1 FROM events WHERE lead_id=? AND tipo='alerta_gerencia'").get(lead.id));
});

test('el reloj respeta el horario laboral', () => {
  const horario = { activo: true, dias: [1, 2, 3, 4, 5, 6], desde: '08:00', hasta: '20:00' };
  // Domingo 16/11/2026 23:00 hora Argentina = lunes 02:00 UTC
  const dom23 = Date.UTC(2026, 10, 17, 2, 0);
  const vence = engine.vencimiento(dom23, 20, horario);
  assert.equal(new Date(vence).toISOString(), '2026-11-17T11:20:00.000Z'); // lunes 08:20 AR
  // Sábado 19:50 -> 10 min el sábado + 10 min el lunes
  const sab1950 = Date.UTC(2026, 10, 14, 22, 50);
  assert.equal(new Date(engine.vencimiento(sab1950, 20, horario)).toISOString(), '2026-11-16T11:10:00.000Z');
});

test('no se puede escribir fuera de la ventana de 24 h', async () => {
  const lead = entra('5493624000000', 'Hola, consulta');
  db.prepare('UPDATE leads SET ultimo_in_at=? WHERE id=?').run(Date.now() - 25 * 3600e3, lead.id);
  await assert.rejects(engine.enviarMensaje(lead.id, U('juanchi'), 'Hola!'), /24 h/);
});

test('métricas por vendedor y origen', () => {
  const m = metricas(Date.now() - 864e5, Date.now() + 864e5);
  assert.ok(m.totales.leads >= 5);
  assert.equal(m.totales.vendidos, 1);
  assert.equal(m.totales.monto_usd, 18500);
  const j = m.porVendedor.find((v) => v.nombre === 'Juanchi');
  assert.equal(j.vendidos, 1);
  assert.ok(m.porOrigen.find((o) => o.nombre === 'Instagram publicación'));
  const c = m.porVendedor.find((v) => v.nombre === 'Cristian');
  assert.equal(c.timeouts, 1);
});

test('HTTP: webhook con firma, login y API', async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // verificación del webhook
    const v = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=verif-123&hub.challenge=42`);
    assert.equal(await v.text(), '42');

    const payload = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
      contacts: [{ wa_id: '5493794999999', profile: { name: 'Pedro Corrientes' } }],
      messages: [{ from: '5493794999999', id: 'wamid.TEST1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hola! Quiero info de la FISHING 6.0' } }],
    } }] }] });
    const firma = 'sha256=' + crypto.createHmac('sha256', 'secreto-de-prueba').update(payload).digest('hex');
    const bad = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=00' }, body: payload });
    assert.equal(bad.status, 401);
    const ok = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': firma }, body: payload });
    assert.equal(ok.status, 200);
    await new Promise((r) => setTimeout(r, 50));
    const lead = db.prepare("SELECT l.*, p.nombre producto FROM leads l JOIN contacts c ON c.id=l.contact_id LEFT JOIN catalogo p ON p.id=l.producto_id WHERE c.wa_id='5493794999999'").get();
    assert.equal(lead.producto, 'FISHING 6.0');

    // login
    const cred = fs.readFileSync(path.join(dir, 'credenciales-iniciales.txt'), 'utf8');
    const clave = cred.match(/usuario: cristian\s+clave: (\S+)/)[1];
    const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'nal' };
    const lg = await fetch(`${base}/api/login`, { method: 'POST', headers: H, body: JSON.stringify({ usuario: 'cristian', clave }) });
    assert.equal(lg.status, 200);
    const cookie = lg.headers.get('set-cookie').split(';')[0];
    const pool = await fetch(`${base}/api/leads?vista=pool`, { headers: { Cookie: cookie } }).then((r) => r.json());
    assert.ok(pool.leads.some((l) => l.id === lead.id));
    // sin header anti-CSRF se rechaza
    const csrf = await fetch(`${base}/api/leads/${lead.id}/tomar`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(csrf.status, 403);
    const tk = await fetch(`${base}/api/leads/${lead.id}/tomar`, { method: 'POST', headers: { ...H, Cookie: cookie } });
    assert.equal(tk.status, 200);
    // un vendedor no ve métricas
    const met = await fetch(`${base}/api/metricas`, { headers: { Cookie: cookie } });
    assert.equal(met.status, 403);
  } finally { server.close(); }
});
