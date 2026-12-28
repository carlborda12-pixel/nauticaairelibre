// Pruebas de las reglas de negocio contra un Postgres real.
// Requiere un Postgres local: PGHOST=/tmp/pg PGPORT=54329 npm test
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const cfg = { host: process.env.PGHOST || '/tmp/pg', port: Number(process.env.PGPORT || 54329), user: 'postgres' };
const DB = 'nautica_test';
let db;
const U = {};
const MIN = 60e3;

async function sql(q, params = []) { return (await db.query(q, params)).rows; }

// Ejecuta como un usuario del panel (rol authenticated + auth.uid())
async function como(usuario, q, params = []) {
  await db.query('begin');
  try {
    await db.query("select set_config('test.uid', $1, true)", [U[usuario]]);
    await db.query('set local role authenticated');
    const r = await db.query(q, params);
    await db.query('commit');
    return r.rows;
  } catch (e) { await db.query('rollback'); throw e; }
}
// Como la Edge Function (service_role)
async function servicio(q, params = []) {
  await db.query('begin');
  try {
    await db.query('set local role service_role');
    const r = await db.query(q, params);
    await db.query('commit');
    return r.rows;
  } catch (e) { await db.query('rollback'); throw e; }
}

let n = 0;
const entra = async (wa, texto, extra = {}) => (await servicio('select public.procesar_entrante($1) r', [{
  wa_id: wa, nombre: extra.nombre ?? null, msg_id: `t-${++n}`, tipo: 'text', cuerpo: texto, ts: Date.now(), ...extra,
}]))[0].r;
const lead = async (id) => (await sql('select * from leads where id = $1', [id]))[0];
const tick = async (masMin) => (await servicio("select public.tick(now() + make_interval(mins => $1)) r", [masMin]))[0].r;

before(async () => {
  const admin = new pg.Client({ ...cfg, database: 'postgres' });
  await admin.connect();
  await admin.query(`drop database if exists ${DB}`);
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new pg.Client({ ...cfg, database: DB });
  await db.connect();
  await db.query("set client_min_messages = warning");
  for (const f of ['test/bootstrap.sql', 'supabase/migrations/20261115000001_esquema.sql', 'supabase/migrations/20261115000002_catalogo.sql',
    'supabase/migrations/20261116000001_provincia_y_canal.sql', 'supabase/migrations/20261122000001_chat_equipo.sql', 'supabase/migrations/20261123000001_volumen.sql', 'supabase/migrations/20261127000001_asignacion_privacidad.sql', 'supabase/migrations/20261128000001_enviar_multimedia.sql', 'supabase/migrations/20261129000001_lineas.sql', 'supabase/migrations/20261207000001_videollamada.sql', 'supabase/migrations/20261211000001_reparto_gerencia_y_censura.sql']) {
    await db.query(readFileSync(f, 'utf8'));
  }
  for (const [usuario, nombre, rol, recibe] of [
    ['juanchi', 'Juanchi', 'vendedor', true], ['jorge', 'Jorge', 'vendedor', true], ['cristian', 'Cristian', 'vendedor', true],
    ['gerencia', 'Gerencia', 'admin', false], ['admin', 'Administración', 'admin', false]]) {
    const [{ id }] = await sql('insert into auth.users(id, email) values (gen_random_uuid(), $1) returning id', [`${usuario}@nautica.local`]);
    await sql('insert into perfiles(id, nombre, usuario, rol, recibe_leads) values ($1,$2,$3,$4,$5)', [id, nombre, usuario, rol, recibe]);
    U[usuario] = id;
  }
  await sql(`update ajustes set valor = '{"activo": false, "dias": [], "desde": "08:00", "hasta": "20:00"}' where clave = 'horario'`);
  // Las pruebas de siempre usan el reparto automático; las del reparto por gerencia lo cambian al final
  await sql(`update ajustes set valor = '"automatico"' where clave = 'reparto'`);
});
after(async () => { await db?.end(); });

test('un usuario sin sesión no puede llamar a nada', async () => {
  await db.query('begin');
  await db.query('set local role anon');
  await assert.rejects(db.query("select public.listar_leads('pool','')"), /permission denied/);
  await db.query('rollback');
  await assert.rejects(como('juanchi', "select public.procesar_entrante('{}')"), /permission denied/);
  await assert.rejects(como('juanchi', 'select public.tick()'), /permission denied/);
});

test('lead de zona neutral cae a la bolsa; el primero que toma se lo queda', async () => {
  const p = (await sql("select id from catalogo where nombre = 'ECLIPSE 21 SR'"))[0];
  const r = await entra('5493514111111', 'Hola, info de la ECLIPSE 21 SR', { nombre: 'Ana Córdoba', producto_id: p.id, origen: 'Instagram publicación' });
  assert.equal(r.nuevo, true);
  assert.equal(r.estado, 'pendiente');
  const pool = (await como('juanchi', "select public.listar_leads('pool','') r"))[0].r;
  assert.ok(pool.leads.some((l) => l.id === r.lead_id && l.producto === 'ECLIPSE 21 SR'));
  await como('cristian', 'select public.tomar_lead($1)', [r.lead_id]);
  await assert.rejects(como('juanchi', 'select public.tomar_lead($1)', [r.lead_id]), /Ya lo tomó Cristian/);
  await assert.rejects(como('juanchi', 'select public.ver_lead($1)', [r.lead_id]), /otro vendedor/);
  // RLS directa (lo que usa Realtime): Juanchi no ve la fila, Cristian y gerencia sí
  assert.equal((await como('juanchi', 'select count(*)::int n from leads where id = $1', [r.lead_id]))[0].n, 0);
  assert.equal((await como('cristian', 'select count(*)::int n from leads where id = $1', [r.lead_id]))[0].n, 1);
  assert.equal((await como('gerencia', 'select count(*)::int n from mensajes where lead_id = $1', [r.lead_id]))[0].n, 1);
});

test('si el que tomó no responde a tiempo, vuelve a la bolsa y se avisa', async () => {
  const [{ id }] = await sql("select l.id from leads l join contactos c on c.id = l.contacto_id where c.wa_id = '5493514111111'");
  assert.equal((await tick(19)).liberados, 0);
  assert.equal((await tick(21)).liberados, 1);
  const l = await lead(id);
  assert.equal(l.estado, 'pendiente');
  assert.equal(l.asignado_a, null);
  const ev = await sql("select detalle from eventos where lead_id = $1 and tipo = 'liberado_timeout'", [id]);
  assert.match(ev[0].detalle, /Cristian no respondió/);
  const notif = await sql("select titulo, destinatarios from notificaciones where titulo like '⏰%' order by id");
  assert.ok(notif.some((x) => x.titulo.includes('Sin respuesta de Cristian') && !x.destinatarios.includes(U.cristian)));
});

test('responder desde la bolsa toma el lead y deja al vendedor como titular', async () => {
  const [{ id }] = await sql("select l.id from leads l join contactos c on c.id = l.contacto_id where c.wa_id = '5493514111111'");
  const prep = (await servicio('select public.preparar_envio($1, $2) r', [id, U.juanchi]))[0].r;
  assert.equal(prep.wa_id, '5493514111111');
  await servicio("select public.registrar_salida($1, $2, 'Hola Ana!', 'wamid.X1', 'sent')", [id, U.juanchi]);
  const l = await lead(id);
  assert.equal(l.estado, 'asignado');
  assert.equal(l.asignado_a, U.juanchi);
  assert.equal(l.primera_respuesta_por, U.juanchi);
  assert.equal(l.vence_at, null);
  const [c] = await sql('select titular_id from contactos where wa_id = $1', ['5493514111111']);
  assert.equal(c.titular_id, U.juanchi);
  assert.equal((await tick(90)).liberados, 0);
  // estado de entrega no retrocede
  await servicio("select public.procesar_estado('wamid.X1', 'read')");
  await servicio("select public.procesar_estado('wamid.X1', 'delivered')");
  assert.equal((await sql("select estado from mensajes where wa_msg_id = 'wamid.X1'"))[0].estado, 'read');
});

test('venta; si el cliente vuelve a escribir va directo a su titular', async () => {
  const [{ id }] = await sql("select l.id from leads l join contactos c on c.id = l.contacto_id where c.wa_id = '5493514111111'");
  await assert.rejects(como('juanchi', "select public.cerrar_lead($1, 'vendido', 0)", [id]), /monto/);
  await assert.rejects(como('jorge', "select public.cerrar_lead($1, 'vendido', 100)", [id]), /otro vendedor/);
  await como('juanchi', "select public.cerrar_lead($1, 'vendido', 18500)", [id]);
  const r = await entra('5493514111111', 'Hola Juanchi, consulta por el service');
  assert.notEqual(r.lead_id, id);
  const l = await lead(r.lead_id);
  assert.equal(l.estado, 'asignado');
  assert.equal(l.motivo_asignacion, 'titular');
  assert.equal(l.asignado_a, U.juanchi);
});

test('Posadas (376) va al titular de zona; si no responde, a la bolsa', async () => {
  const r = await entra('5493764123456', 'Hola quiero info del G1 165');
  const l = await lead(r.lead_id);
  assert.equal(l.asignado_a, U.jorge);
  assert.equal(l.motivo_asignacion, 'zona Posadas');
  await tick(25);
  assert.equal((await lead(r.lead_id)).estado, 'pendiente');
});

test('si nadie toma la consulta, alerta a gerencia una sola vez', async () => {
  const r = await entra('5491155554444', 'Hola');
  assert.equal(r.estado, 'pendiente');
  assert.ok((await tick(21)).alertas >= 1);
  assert.equal((await tick(22)).alertas, 0);
});

test('mensajes duplicados de Meta se ignoran', async () => {
  const a = await entra('5491100000000', 'hola', { msg_id: 'wamid.DUP' });
  const b = await entra('5491100000000', 'hola', { msg_id: 'wamid.DUP' });
  assert.ok(a.lead_id);
  assert.equal(b.duplicado, true);
});

test('el reloj respeta el horario de atención', async () => {
  const h = { activo: true, dias: [1, 2, 3, 4, 5, 6], desde: '08:00', hasta: '20:00' };
  const [{ v }] = await sql("select public.vencimiento('2026-11-16 23:00-03', 20, $1) v", [h]); // domingo 23:00
  assert.equal(v.toISOString(), '2026-11-17T11:20:00.000Z'); // lunes 08:20 AR
  const [{ w }] = await sql("select public.vencimiento('2026-11-14 19:50-03', 20, $1) w", [h]); // sábado 19:50
  assert.equal(w.toISOString(), '2026-11-16T11:10:00.000Z'); // lunes 08:10 AR
});

test('no se puede escribir fuera de la ventana de 24 h', async () => {
  const r = await entra('5493624000000', 'Hola, consulta');
  await sql("update leads set ultimo_in_at = now() - interval '25 hours' where id = $1", [r.lead_id]);
  await assert.rejects(servicio('select public.preparar_envio($1, $2)', [r.lead_id, U.juanchi]), /24 h/);
});

test('la bienvenida automática no cuenta como respuesta', async () => {
  await sql(`update ajustes set valor = '{"activo": true, "texto": "Hola! Ya te atendemos."}' where clave = 'bienvenida'`);
  const r = await entra('5493511231234', 'Hola');
  assert.equal(r.bienvenida, 'Hola! Ya te atendemos.');
  await servicio("select public.registrar_salida($1, null, 'Hola! Ya te atendemos.', 'wamid.AUTO', 'sent', 'auto')", [r.lead_id]);
  assert.equal((await lead(r.lead_id)).primera_respuesta_at, null);
  await sql(`update ajustes set valor = '{"activo": false, "texto": ""}' where clave = 'bienvenida'`);
});

test('notas, etapa, producto y datos del cliente', async () => {
  const r = await entra('5493512223333', 'hola');
  await como('cristian', 'select public.tomar_lead($1)', [r.lead_id]);
  await como('cristian', "select public.agregar_nota($1, 'Llamar a la tarde')", [r.lead_id]);
  const [{ id: pid }] = await sql("select id from catalogo where nombre = 'FISHING 6.0'");
  await como('cristian', 'select public.actualizar_lead($1, $2)', [r.lead_id, { etapa: 'Presupuesto enviado', producto_id: pid, nombre: 'Pedro', localidad: 'Oberá' }]);
  await assert.rejects(como('cristian', 'select public.actualizar_lead($1, $2)', [r.lead_id, { etapa: 'Inventada' }]), /Etapa inválida/);
  const v = (await como('cristian', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  assert.equal(v.lead.etapa, 'Presupuesto enviado');
  assert.equal(v.lead.producto, 'FISHING 6.0');
  assert.equal(v.contacto.nombre, 'Pedro');
  assert.equal(v.contacto.localidad, 'Oberá');
  assert.ok(v.mensajes.some((m) => m.direccion === 'nota' && m.autor === 'Cristian'));
});

test('métricas y exportación solo para gerencia', async () => {
  await assert.rejects(como('juanchi', 'select public.metricas()'), /Solo gerencia/);
  const m = (await como('gerencia', 'select public.metricas() r'))[0].r;
  assert.ok(m.totales.leads >= 5);
  assert.equal(m.totales.vendidos, 1);
  assert.equal(Number(m.totales.monto_usd), 18500);
  const j = m.porVendedor.find((v) => v.nombre === 'Juanchi');
  assert.equal(j.vendidos, 1);
  assert.equal(m.porVendedor.find((v) => v.nombre === 'Cristian').timeouts, 1);
  assert.ok(m.porOrigen.some((o) => o.nombre === 'Instagram publicación'));
  assert.ok(m.porDia.length >= 1);
  const ex = (await como('admin', 'select public.exportar_leads() r'))[0].r;
  assert.ok(ex.length >= 5 && ex[0].length === 18);
});

test('ajustes y usuarios', async () => {
  await assert.rejects(como('jorge', "select public.guardar_ajustes('{\"minutos_respuesta\": 5}')"), /Solo gerencia/);
  await como('gerencia', 'select public.guardar_ajustes($1)', [{
    minutos_respuesta: 15, horario: { activo: true, dias: ['1', '2', 9], desde: '09:00', hasta: '19:00' },
    zonas: { activo: true, lista: [{ nombre: 'Posadas', prefijos: '376, 3764', titular: 'Jorge' }, { nombre: '', prefijos: '1' }] },
  }]);
  const a = (await como('gerencia', 'select public.admin_ajustes() r'))[0].r;
  assert.equal(a.minutos_respuesta, 15);
  assert.deepEqual(a.horario.dias, [1, 2]);
  assert.deepEqual(a.zonas.lista, [{ nombre: 'Posadas', prefijos: ['376', '3764'], titular: 'Jorge' }]);
  await assert.rejects(como('gerencia', "select public.admin_actualizar_usuario($1, '{\"activo\": false}')", [U.gerencia]), /vos mismo/);
  // desactivar a un vendedor libera sus consultas abiertas
  const r = await entra('5493516667777', 'hola');
  await como('jorge', 'select public.tomar_lead($1)', [r.lead_id]);
  await como('gerencia', "select public.admin_actualizar_usuario($1, '{\"activo\": false}')", [U.jorge]);
  assert.equal((await lead(r.lead_id)).estado, 'pendiente');
  await como('gerencia', "select public.admin_actualizar_usuario($1, '{\"activo\": true}')", [U.jorge]);
  const cfg = (await como('jorge', 'select public.mi_config() r'))[0].r;
  assert.equal(cfg.user.nombre, 'Jorge');
  assert.equal(cfg.minutos, 15);
});

test('coexistencia: respuesta desde el celular detiene el reloj', async () => {
  const r = await entra('5493519998888', 'hola');
  await servicio('select public.procesar_eco($1)', [{ wa_id: '5493519998888', msg_id: 'wamid.ECO', tipo: 'text', cuerpo: 'Hola! te atiendo' }]);
  const l = await lead(r.lead_id);
  assert.ok(l.primera_respuesta_at);
  assert.equal(l.vence_at, null);
});

test('provincia y localidad salen de la característica del teléfono', async () => {
  const casos = [
    ['5493764555001', 'Posadas', 'Misiones'], ['5493757555002', 'Puerto Iguazú', 'Misiones'],
    ['5493624555003', 'Resistencia', 'Chaco'], ['5491145550004', 'AMBA', 'CABA / GBA'],
    ['5492944555005', 'San Carlos de Bariloche', 'Río Negro'], ['595981555006', null, 'Paraguay'],
    ['5511955550007', null, 'Brasil'],
  ];
  for (const [wa, loc, prov] of casos) {
    await entra(wa, 'hola');
    const c = (await sql('select localidad, provincia from contactos where wa_id = $1', [wa]))[0];
    assert.deepEqual([c.localidad, c.provincia], [loc, prov], wa);
  }
  // lo que corrige el vendedor no se pisa cuando el cliente vuelve a escribir
  const r = await entra('5493764555008', 'hola');
  await como('gerencia', 'select public.actualizar_lead($1, $2)', [r.lead_id, { localidad: 'Oberá' }]);
  await entra('5493764555008', 'sigo interesado');
  assert.equal((await sql("select localidad from contactos where wa_id = '5493764555008'"))[0].localidad, 'Oberá');
  // aparece en la bandeja, se puede buscar y figura en métricas
  const lista = (await como('gerencia', "select public.listar_leads('todos', 'iguaz') r"))[0].r.leads;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].provincia, 'Misiones');
  const m = (await como('gerencia', 'select public.metricas() r'))[0].r;
  assert.ok(m.porProvincia.find((x) => x.nombre === 'Misiones').leads >= 3);
  assert.ok(m.porLocalidad.find((x) => x.nombre === 'Puerto Iguazú (Misiones)'));
  assert.ok(m.porLocalidad.find((x) => x.nombre === 'Paraguay'));
  // la tabla y la función no son accesibles desde el panel
  await assert.rejects(como('jorge', 'select * from caracteristicas'), /permission denied/);
  await assert.rejects(como('jorge', "select public.ubicacion_telefono('5493764')"), /permission denied/);
  const cfg = (await como('jorge', 'select public.mi_config() r'))[0].r;
  assert.ok(cfg.origenesTodos.includes('Anuncio Instagram'));
});

test('chat del equipo: gerencia sugiere, el vendedor lo ve en tiempo real y nadie más', async () => {
  const r = await entra('5493764777001', 'Hola, precio de la lancha?');
  assert.equal((await lead(r.lead_id)).asignado_a, U.jorge);
  await sql('delete from notificaciones');

  // gerencia escribe una sugerencia -> aviso solo a Jorge
  const m = (await como('gerencia', 'select public.enviar_equipo($1, $2, true) r', [r.lead_id, 'Ofrecele financiación en 12 cuotas']))[0].r;
  assert.equal(m.sugerencia, true);
  assert.equal(m.mio, true);
  const n1 = await sql('select destinatarios, titulo, url from notificaciones');
  assert.deepEqual(n1.map((x) => x.destinatarios), [[U.jorge]]);
  assert.match(n1[0].titulo, /Sugerencia de Gerencia/);
  assert.equal(n1[0].url, `/#lead/${r.lead_id}/equipo`);

  // Jorge lo ve como no leído en su bandeja, lo abre y queda leído
  const fila = async () => (await como('jorge', "select public.listar_leads('mios', '') r"))[0].r.leads.find((x) => x.id === r.lead_id);
  assert.equal((await fila()).equipo_no_leidos, 1);
  const hilo = (await como('jorge', 'select public.listar_equipo($1) r', [r.lead_id]))[0].r;
  assert.equal(hilo.length, 1);
  assert.equal(hilo[0].autor, 'Gerencia');
  assert.equal(hilo[0].mio, false);
  assert.equal((await fila()).equipo_no_leidos, 0);
  assert.equal((await como('jorge', 'select count(*)::int n from chat_equipo where lead_id = $1', [r.lead_id]))[0].n, 1);

  // un vendedor no puede marcar sugerencias; su mensaje avisa a gerencia y administración
  await sql('delete from notificaciones');
  const m2 = (await como('jorge', 'select public.enviar_equipo($1, $2, true) r', [r.lead_id, 'Dale, se lo ofrezco']))[0].r;
  assert.equal(m2.sugerencia, false);
  const dest = (await sql('select destinatarios from notificaciones'))[0].destinatarios.sort();
  assert.deepEqual(dest, [U.gerencia, U.admin].sort());
  assert.equal((await como('gerencia', "select public.listar_leads('todos', '') r"))[0].r.leads.find((x) => x.id === r.lead_id).equipo_no_leidos, 1);

  // otro vendedor no ve el hilo de una consulta ajena
  await assert.rejects(como('juanchi', 'select public.listar_equipo($1)', [r.lead_id]), /otro vendedor/);
  await assert.rejects(como('juanchi', 'select public.enviar_equipo($1, $2)', [r.lead_id, 'hola']), /otro vendedor/);
  assert.equal((await como('juanchi', 'select count(*)::int n from chat_equipo where lead_id = $1', [r.lead_id]))[0].n, 0);
  await assert.rejects(como('jorge', 'select public.enviar_equipo($1, $2)', [r.lead_id, '   ']), /vacío/);
  await assert.rejects(como('jorge', 'select public.equipo_no_leidos($1, $2)', [r.lead_id, U.jorge]), /permission denied/);
});

test('volumen: bandeja paginada sin saltos ni repetidos, y chat paginado', async () => {
  // 130 consultas abiertas nuevas
  for (let i = 0; i < 130; i++) await entra(`54935155${String(10000 + i)}`, `consulta ${i}`);
  const vistos = [];
  let antes = null, antesId = null, hayMas = true, paginas = 0;
  while (hayMas) {
    const r = (await como('gerencia', "select public.listar_leads('todos', '', $1, $2, 50) r", [antes, antesId]))[0].r;
    for (const l of r.leads) vistos.push(l.id);
    const ult = r.leads.at(-1);
    if (ult) { antes = ult.orden; antesId = ult.id; }
    hayMas = r.hay_mas; paginas++;
    assert.ok(paginas < 20);
  }
  const esperado = (await sql(`select id from leads where estado <> 'cerrado' order by coalesce(ultimo_in_at, created_at) desc, id desc`)).map((x) => Number(x.id));
  assert.deepEqual(vistos.map(Number), esperado);
  assert.ok(paginas >= 3);

  // la búsqueda sigue funcionando con los índices nuevos
  const b = (await como('gerencia', "select public.listar_leads('todos', 'consulta') r"))[0].r;
  assert.equal(b.leads.length, 0); // busca por nombre/teléfono/embarcación/provincia, no por texto del mensaje
  const tel = (await como('gerencia', "select public.listar_leads('todos', '3515510005') r"))[0].r;
  assert.equal(tel.leads.length, 1);

  // chat largo: se reciben los últimos 150 y el resto a pedido, en orden
  const r = await entra('5493764999000', 'mensaje 0');
  for (let i = 1; i < 320; i++) await entra('5493764999000', `mensaje ${i}`);
  const d = (await como('gerencia', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  assert.equal(d.mensajes.length, 150);
  assert.equal(d.mensajes_hay_mas, true);
  assert.equal(d.mensajes.at(-1).cuerpo, 'mensaje 319');
  let todos = d.mensajes, hay = true;
  while (hay) {
    const p = (await como('gerencia', 'select public.mensajes_anteriores($1, $2) r', [r.lead_id, todos[0].id]))[0].r;
    todos = [...p.mensajes, ...todos]; hay = p.hay_mas;
  }
  assert.equal(todos.length, 320);
  assert.deepEqual(todos.map((m) => m.cuerpo), Array.from({ length: 320 }, (_, i) => `mensaje ${i}`));
  await assert.rejects(como('juanchi', 'select public.mensajes_anteriores($1, $2)', [r.lead_id, todos[10].id]), /otro vendedor/);
});

test('asignación de clientes, teléfono oculto para vendedores y guardado de chats', async () => {
  // consulta de zona neutral: queda en la bolsa
  const r = await entra('5493516555001', 'Hola, info de la Bermuda', { nombre: 'Laura WhatsApp' });
  const l0 = await lead(r.lead_id);
  assert.equal(l0.estado, 'pendiente');
  const contacto = Number(l0.contacto_id);

  // solo gerencia asigna; al asignar el cliente, la consulta abierta pasa al vendedor
  await assert.rejects(como('jorge', 'select public.asignar_cliente($1, $2)', [contacto, U.jorge]), /Solo gerencia/);
  const a = (await como('gerencia', 'select public.asignar_cliente($1, $2) r', [contacto, U.jorge]))[0].r;
  assert.equal(a.vendedor_fijo_nombre, 'Jorge');
  assert.equal(a.consulta_reasignada, true);
  assert.equal((await lead(r.lead_id)).asignado_a, U.jorge);

  // el vendedor ve el nombre de WhatsApp, pero no el número
  const fila = (await como('jorge', "select public.listar_leads('mios', '') r"))[0].r.leads.find((x) => x.id === r.lead_id);
  assert.equal(fila.nombre, 'Laura WhatsApp');
  assert.equal(fila.wa_id, null);
  assert.equal(fila.telefono, null);
  const det = (await como('jorge', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  assert.equal(det.contacto.telefono_oculto, true);
  assert.equal(det.contacto.wa_id, undefined);
  assert.equal(det.contacto.vendedor_fijo_nombre, 'Jorge');
  assert.ok(!JSON.stringify(det).includes('5493516555001'));
  await assert.rejects(como('jorge', 'select public.ver_lead_completo($1)', [r.lead_id]), /permission denied/);
  await assert.rejects(como('jorge', 'select public.preparar_envio($1, $2)', [r.lead_id, U.jorge]), /permission denied/);
  // tampoco puede encontrarlo buscando el número
  assert.equal((await como('jorge', "select public.listar_leads('mios', '3516555001') r"))[0].r.leads.length, 0);
  // gerencia sí
  assert.equal((await como('gerencia', 'select public.ver_lead($1) r', [r.lead_id]))[0].r.contacto.wa_id, '5493516555001');
  assert.equal((await como('gerencia', "select public.listar_leads('todos', '3516555001') r"))[0].r.leads.length, 1);
  // los avisos no muestran el número
  assert.doesNotMatch((await sql('select public.titulo_lead($1) t', [r.lead_id]))[0].t, /\d{6}/);

  // se puede desactivar desde Configuración
  await como('gerencia', 'select public.guardar_privacidad(false)');
  assert.equal((await como('jorge', 'select public.ver_lead($1) r', [r.lead_id]))[0].r.contacto.wa_id, '5493516555001');
  await como('gerencia', 'select public.guardar_privacidad(true)');

  // guardar el chat: conversación completa, sin número para el vendedor, y queda registrado
  await entra('5493516555001', 'Segundo mensaje');
  const ex = (await como('jorge', 'select public.exportar_chat($1) r', [r.lead_id]))[0].r;
  assert.equal(ex.cliente, 'Laura WhatsApp');
  assert.equal(ex.telefono, null);
  assert.equal(ex.mensajes.length, 2);
  assert.equal((await como('gerencia', 'select public.exportar_chat($1) r', [r.lead_id]))[0].r.telefono, '+5493516555001');
  assert.equal((await sql("select count(*)::int n from eventos where lead_id = $1 and tipo = 'chat_guardado'", [r.lead_id]))[0].n, 2);
  await assert.rejects(como('juanchi', 'select public.exportar_chat($1)', [r.lead_id]), /otro vendedor/);

  // la próxima consulta del cliente va directo a su vendedor fijo
  await como('jorge', 'select public.cerrar_lead($1, $2)', [r.lead_id, 'perdido']);
  await sql("update contactos set ultima_actividad = now() - interval '200 days' where id = $1", [contacto]);
  const r2 = await entra('5493516555001', 'Volví, ¿siguen con la promo?');
  const l2 = await lead(r2.lead_id);
  assert.equal(l2.asignado_a, U.jorge);
  assert.equal(l2.motivo_asignacion, 'cliente asignado');

  // asignar varias consultas de una vez, con un solo aviso
  const ids = [];
  for (const t of ['5493516555101', '5493516555102', '5493516555103']) ids.push((await entra(t, 'hola')).lead_id);
  await sql('delete from notificaciones');
  const n = (await como('gerencia', 'select public.asignar_leads($1, $2) n', [ids, U.juanchi]))[0].n;
  assert.equal(n, 3);
  for (const id of ids) assert.equal((await lead(id)).asignado_a, U.juanchi);
  const avisos = await sql('select titulo, destinatarios from notificaciones');
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].titulo, /3 consultas/);
  await assert.rejects(como('jorge', 'select public.asignar_leads($1, $2)', [ids, U.jorge]), /Solo gerencia/);
});

test('audios, fotos y documentos enviados desde el panel', async () => {
  const r = await entra('5493516777001', 'Hola, mandame fotos de la lancha', { nombre: 'Rocío' });
  await servicio('select public.preparar_envio($1, $2)', [r.lead_id, U.juanchi]);
  await servicio("select public.registrar_salida($1, $2, '', 'wamid.A1', 'sent', 'audio', 'media-a1')", [r.lead_id, U.juanchi]);
  await servicio("select public.registrar_salida($1, $2, 'Así queda por dentro', 'wamid.F1', 'sent', 'image', 'media-f1')", [r.lead_id, U.juanchi]);
  const det = (await como('juanchi', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  const out = det.mensajes.filter((m) => m.direccion === 'out');
  assert.deepEqual(out.map((m) => [m.tipo, m.media_id, m.cuerpo]), [['audio', 'media-a1', null], ['image', 'media-f1', 'Así queda por dentro']]);
  const l = await lead(r.lead_id);
  assert.equal(l.asignado_a, U.juanchi);           // responder con un archivo también toma la consulta
  assert.ok(l.primera_respuesta_at);                // y cuenta como primera respuesta (corta el reloj)
  // los textos de siempre siguen funcionando con la firma anterior
  await servicio("select public.registrar_salida($1, $2, 'Te paso precio', 'wamid.T1', 'sent')", [r.lead_id, U.juanchi]);
  await assert.rejects(como('juanchi', "select public.registrar_salida($1, $2, 'x', 'w', 'sent')", [r.lead_id, U.juanchi]), /permission denied/);
});

test('varias líneas: cada una con su vendedor, se responde desde la misma', async () => {
  // La primera vez que escribe alguien a un número de Meta, la línea se crea sola
  const a = await entra('5493794700001', 'Hola desde Corrientes', { phone_number_id: 'PN-CTES', display_phone: '+54 9 379 400-0000' });
  assert.ok(a.phone_number_id === 'PN-CTES');
  const ctes = (await sql("select * from lineas where phone_number_id = 'PN-CTES'"))[0];
  assert.equal(ctes.telefono, '5493794000000');
  // Gerencia le pone nombre y vendedor
  await como('gerencia', 'select public.guardar_linea($1)', [{ id: ctes.id, nombre: 'Corrientes', vendedor_id: U.jorge }]);
  await assert.rejects(como('jorge', 'select public.guardar_linea($1)', [{ id: ctes.id, nombre: 'X' }]), /Solo gerencia/);
  const mis = (await como('gerencia', 'select public.guardar_linea($1) r', [{ nombre: 'Misiones', vendedor_id: U.cristian }]))[0].r;
  assert.equal(mis.phone_number_id, `sim-${mis.id}`);   // sin ID de Meta: línea de prueba

  // Consulta nueva por Corrientes -> vendedor de esa línea
  const b = await entra('5491155500001', 'Precio de la Eclipse', { phone_number_id: 'PN-CTES' });
  let l = await lead(b.lead_id);
  assert.equal(l.linea_id, ctes.id); assert.equal(l.asignado_a, U.jorge); assert.equal(l.motivo_asignacion, 'línea Corrientes');
  // El mismo cliente escribe a Misiones: es otra consulta, del vendedor de Misiones
  const c = await entra('5491155500001', 'Y en Posadas la tienen?', { phone_number_id: mis.phone_number_id });
  assert.notEqual(c.lead_id, b.lead_id);
  l = await lead(c.lead_id); assert.equal(l.asignado_a, U.cristian);
  // Vuelve a escribir a Corrientes: entra en la consulta de Corrientes
  const d = await entra('5491155500001', 'Gracias', { phone_number_id: 'PN-CTES' });
  assert.equal(d.lead_id, b.lead_id);
  // Se responde desde el número de la línea
  const prep = (await servicio('select public.preparar_envio($1, $2) r', [b.lead_id, U.jorge]))[0].r;
  assert.equal(prep.phone_number_id, 'PN-CTES');
  // Un cliente con vendedor fijo va a su vendedor aunque escriba a otra línea
  const e = await entra('5493516900001', 'Hola', { phone_number_id: 'PN-CTES' });
  const cid = (await lead(e.lead_id)).contacto_id;
  await como('gerencia', 'select public.asignar_cliente($1, $2)', [cid, U.juanchi]);
  const f = await entra('5493516900001', 'Otra consulta', { phone_number_id: mis.phone_number_id });
  assert.equal((await lead(f.lead_id)).asignado_a, U.juanchi);
  // Gerencia puede reasignar igual
  await como('gerencia', 'select public.reasignar_lead($1, $2)', [b.lead_id, U.cristian]);
  assert.equal((await lead(b.lead_id)).asignado_a, U.cristian);

  // Filtro por línea en la bandeja, con contadores de esa línea
  const todas = (await como('gerencia', "select public.listar_leads('todos', '', null, null, 300, $1) r", [mis.id]))[0].r;
  assert.ok(todas.leads.length >= 2 && todas.leads.every((x) => x.linea === 'Misiones'));
  assert.equal(todas.counts.todos, todas.leads.length);
  // El panel recibe las líneas; el ID de Meta solo lo ve gerencia
  const cfgV = (await como('jorge', 'select public.mi_config() r'))[0].r;
  assert.ok(cfgV.lineas.some((x) => x.nombre === 'Corrientes' && x.vendedor === 'Jorge' && !('phone_number_id' in x)));
  const cfgG = (await como('gerencia', 'select public.mi_config() r'))[0].r;
  assert.ok(cfgG.lineas.some((x) => x.phone_number_id === 'PN-CTES'));
  // Métricas por línea
  const met = (await como('gerencia', 'select public.metricas() r'))[0].r;
  assert.ok(met.porLinea.some((x) => x.nombre === 'Corrientes' && x.leads >= 1));
  // Los ecos del celular van a la consulta de esa línea
  await servicio('select public.procesar_eco($1)', [{ wa_id: '5491155500001', msg_id: 'eco-1', tipo: 'text', cuerpo: 'Te llamo', phone_number_id: mis.phone_number_id }]);
  assert.equal((await sql("select lead_id from mensajes where wa_msg_id = 'eco-1'"))[0].lead_id, String(c.lead_id));
  // Sin número de Meta (configuración de un solo número) todo sigue igual que antes
  const g = await entra('5493516900099', 'Hola sin línea');
  assert.equal((await lead(g.lead_id)).linea_id, null);
});

test('link de videollamada: cada uno guarda el suyo, gerencia el de cualquiera', async () => {
  // Se normaliza (agrega https://) y queda en la configuración del usuario
  const r = (await como('jorge', "select public.guardar_link_video('meet.google.com/abc-defg-hij') r"))[0].r;
  assert.equal(r, 'https://meet.google.com/abc-defg-hij');
  assert.equal((await como('jorge', 'select public.mi_config() r'))[0].r.user.link_video, 'https://meet.google.com/abc-defg-hij');
  // Lo que ya tenía mi_config sigue estando (líneas, usuarios, etc.)
  const cfg = (await como('jorge', 'select public.mi_config() r'))[0].r;
  assert.ok(Array.isArray(cfg.lineas) && Array.isArray(cfg.usuarios) && cfg.user.nombre === 'Jorge');
  // Sin link, viene null
  assert.equal((await como('cristian', 'select public.mi_config() r'))[0].r.user.link_video, null);
  // Links inválidos
  await assert.rejects(como('jorge', "select public.guardar_link_video('https://meet.google.com/a b')"), /https/);
  await assert.rejects(como('jorge', "select public.guardar_link_video('javascript:alert(1)')"), /https/);
  await assert.rejects(como('jorge', "select public.guardar_link_video('http://inseguro.com/sala')"), /https/);
  // Un vendedor no puede tocar el de otro
  await assert.rejects(como('jorge', 'select public.guardar_link_video($1, $2)', ['https://zoom.us/j/1', U.cristian]), /Solo gerencia/);
  // Gerencia sí, y lo ve en la lista de usuarios
  await como('gerencia', 'select public.guardar_link_video($1, $2)', ['https://zoom.us/j/123456', U.cristian]);
  const us = (await como('gerencia', 'select public.admin_usuarios() r'))[0].r;
  assert.equal(us.find((u) => u.usuario === 'cristian').link_video, 'https://zoom.us/j/123456');
  // Vacío lo borra
  assert.equal((await como('jorge', "select public.guardar_link_video('') r"))[0].r, null);
  // Sin sesión no se puede
  await db.query('begin'); await db.query('set local role anon');
  await assert.rejects(db.query("select public.guardar_link_video('https://x.com/abc')"), /permission denied/);
  await db.query('rollback');
});

test('censura de números: qué se tapa y qué no', async () => {
  const c = async (t) => (await sql('select public.censurar_telefonos($1) r', [t]))[0].r;
  assert.equal(await c('Llamame al 3764 123456'), 'Llamame al [número oculto]');
  assert.equal(await c('mi cel +54 9 376 412-3456 gracias'), 'mi cel [número oculto] gracias');
  assert.equal(await c('Es el (0376) 15-4123456'), 'Es el [número oculto]');
  assert.equal(await c('3764123456 o 3794000000'), '[número oculto] o [número oculto]');
  // No se tocan precios, montos con miles, fechas ni números cortos
  for (const t of ['Sale $ 45.000.000', 'USD 38000000 final', 'u$s 1250000', 'Te transfiero 12.345.678', 'Paso el 11-12-2026', 'Eclipse 190, motor 115 hp', 'Código 1234567']) {
    assert.equal(await c(t), t, t);
  }
  assert.equal(await c(null), null);
});

test('números censurados para vendedores en chat, bandeja, avisos y chat guardado', async () => {
  await sql('delete from notificaciones');
  const r = await entra('5493764999001', 'Hola! Agendá mi otro número: 376 4555-777. Precio $ 45.000.000?', { nombre: 'Rocío' });
  await como('gerencia', 'select public.reasignar_lead($1, $2)', [r.lead_id, U.juanchi]);
  // Vendedor: tapado en el chat y en la bandeja
  const v = (await como('juanchi', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  const txt = v.mensajes.find((m) => m.direccion === 'in').cuerpo;
  assert.equal(txt, 'Hola! Agendá mi otro número: [número oculto]. Precio $ 45.000.000?');
  const fila = (await como('juanchi', "select public.listar_leads('mios','') r"))[0].r.leads.find((l) => l.id === r.lead_id);
  assert.match(fila.ultimo_texto, /\[número oculto\]/);
  assert.doesNotMatch(fila.ultimo_texto, /4555/);
  const exp = (await como('juanchi', 'select public.exportar_chat($1) r', [r.lead_id]))[0].r;
  assert.ok(exp.mensajes.every((m) => !/4555/.test(m.cuerpo || '')));
  // Aviso al celular: tapado para todos
  const avisos = await sql('select cuerpo from notificaciones');
  assert.ok(avisos.length && avisos.every((a) => !/4555/.test(a.cuerpo)));
  // Gerencia ve el número completo
  const g = (await como('gerencia', 'select public.ver_lead($1) r', [r.lead_id]))[0].r;
  assert.match(g.mensajes.find((m) => m.direccion === 'in').cuerpo, /376 4555-777/);
  // Leer la tabla directo: sin acceso al texto
  await assert.rejects(como('juanchi', 'select cuerpo from mensajes where lead_id = $1', [r.lead_id]), /permission denied/);
  const ok = await como('juanchi', 'select id, lead_id from mensajes where lead_id = $1', [r.lead_id]);
  assert.ok(ok.length >= 1);
});

test('reparto por gerencia: nada se reparte solo y gerencia ubica a cada cliente', async () => {
  await assert.rejects(como('jorge', "select public.guardar_reparto('gerencia')"), /Solo gerencia/);
  assert.equal((await como('gerencia', "select public.guardar_reparto('gerencia') r"))[0].r, 'gerencia');
  assert.equal((await como('jorge', 'select public.mi_config() r'))[0].r.reparto, 'gerencia');
  await sql('delete from notificaciones');

  // Entra por Corrientes (línea con vendedor Jorge): igual queda sin asignar
  const a = await entra('5493794888001', 'Hola, info de la Eclipse', { nombre: 'Martina', phone_number_id: 'PN-CTES' });
  let l = await lead(a.lead_id);
  assert.equal(l.estado, 'pendiente');
  assert.equal(l.asignado_a, null);
  const av = await sql('select titulo, destinatarios from notificaciones');
  assert.ok(av.length === 1 && /asignala/.test(av[0].titulo));
  assert.deepEqual(av[0].destinatarios.sort(), [U.gerencia, U.admin].sort());

  // Los vendedores no la ven, no la pueden tomar ni responder
  const pool = (await como('jorge', "select public.listar_leads('pool','') r"))[0].r;
  assert.equal(pool.leads.length, 0);
  assert.equal(pool.counts.pool, 0);
  await assert.rejects(como('jorge', 'select public.ver_lead($1)', [a.lead_id]), /otro vendedor/);
  await assert.rejects(como('jorge', 'select public.tomar_lead($1)', [a.lead_id]), /asigna gerencia/);
  assert.equal((await como('jorge', 'select count(*)::int n from leads where id = $1', [a.lead_id]))[0].n, 0);
  // Gerencia sí
  const gp = (await como('gerencia', "select public.listar_leads('pool','') r"))[0].r;
  assert.ok(gp.leads.some((x) => x.id === a.lead_id) && gp.counts.pool >= 1);

  // Gerencia la ubica con Cristian: el cliente queda con él
  await como('gerencia', 'select public.reasignar_lead($1, $2)', [a.lead_id, U.cristian]);
  assert.equal((await sql('select vendedor_fijo from contactos where wa_id = $1', ['5493794888001']))[0].vendedor_fijo, U.cristian);
  assert.ok((await como('cristian', 'select public.ver_lead($1) r', [a.lead_id]))[0].r);

  // Si no responde a tiempo: sigue siendo suya y se avisa a gerencia
  await sql('delete from notificaciones');
  await sql("update leads set vence_at = now() - interval '1 minute' where id = $1", [a.lead_id]);   // se le pasó el plazo
  await tick(0);
  l = await lead(a.lead_id);
  assert.equal(l.estado, 'asignado');
  assert.equal(l.asignado_a, U.cristian);
  const t = await sql('select titulo, destinatarios from notificaciones where url = $1', [`/#lead/${a.lead_id}`]);
  assert.ok(t.length === 1 && /no respondió/.test(t[0].titulo) && !t[0].destinatarios.includes(U.jorge));
  await tick(60);   // no se repite
  assert.equal((await sql('select count(*)::int n from notificaciones where url = $1', [`/#lead/${a.lead_id}`]))[0].n, 1);

  // Vuelve a escribir más adelante (consulta cerrada): le llega directo a Cristian
  await como('cristian', "select public.cerrar_lead($1, 'perdido')", [a.lead_id]);
  const b = await entra('5493794888001', 'Hola de nuevo', { phone_number_id: 'PN-CTES' });
  l = await lead(b.lead_id);
  assert.equal(l.asignado_a, U.cristian);
  assert.equal(l.motivo_asignacion, 'cliente asignado');

  // Cristian la devuelve: vuelve a «Sin asignar», el cliente se libera y se avisa a gerencia
  await sql('delete from notificaciones');
  await como('cristian', 'select public.liberar_lead($1)', [b.lead_id]);
  l = await lead(b.lead_id);
  assert.equal(l.estado, 'pendiente');
  assert.equal((await sql('select vendedor_fijo from contactos where wa_id = $1', ['5493794888001']))[0].vendedor_fijo, null);
  const d = await sql('select titulo, destinatarios from notificaciones');
  assert.ok(d.length === 1 && /devolvió/.test(d[0].titulo) && d[0].destinatarios.every((x) => [U.gerencia, U.admin].includes(x)));

  // Asignar varias de una vez también ubica a los clientes
  const c1 = await entra('5493794888002', 'Consulta A', { phone_number_id: 'PN-CTES' });
  const c2 = await entra('5493794888003', 'Consulta B', { phone_number_id: 'PN-CTES' });
  await como('gerencia', 'select public.asignar_leads($1, $2)', [[c1.lead_id, c2.lead_id], U.juanchi]);
  const fijos = await sql("select vendedor_fijo from contactos where wa_id in ('5493794888002','5493794888003')");
  assert.ok(fijos.every((f) => f.vendedor_fijo === U.juanchi));

  // Volver al automático: la línea vuelve a repartir
  await como('gerencia', "select public.guardar_reparto('automatico')");
  const e = await entra('5493794888009', 'Hola', { phone_number_id: 'PN-CTES' });
  assert.equal((await lead(e.lead_id)).asignado_a, U.jorge);
  await como('gerencia', "select public.guardar_reparto('gerencia')");
});

test('WhatsApp de los usuarios del equipo', async () => {
  assert.equal((await como('gerencia', 'select public.guardar_telefono_usuario($1, $2) r', [U.jorge, '3764 64-6348']))[0].r, '5493764646348');
  assert.equal((await como('gerencia', 'select public.guardar_telefono_usuario($1, $2) r', [U.cristian, '+54 379 4003779']))[0].r, '5493794003779');
  assert.equal((await como('gerencia', 'select public.guardar_telefono_usuario($1, $2) r', [U.juanchi, '03794227420']))[0].r, '5493794227420');
  await assert.rejects(como('gerencia', 'select public.guardar_telefono_usuario($1, $2)', [U.jorge, '1234']), /inválido/);
  await assert.rejects(como('jorge', 'select public.guardar_telefono_usuario($1, $2)', [U.jorge, '3764646348']), /Solo gerencia/);
  const us = (await como('gerencia', 'select public.admin_usuarios() r'))[0].r;
  assert.equal(us.find((u) => u.usuario === 'jorge').telefono, '5493764646348');
  assert.equal((await como('gerencia', "select public.guardar_telefono_usuario($1, '') r", [U.jorge]))[0].r, null);
});
