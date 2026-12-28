-- =====================================================================
-- 1) Reparto «solo gerencia»
--    Las consultas nuevas ya no se reparten solas por línea, zona ni
--    cliente habitual: quedan «Sin asignar» y gerencia las ubica.
--    Cuando gerencia asigna una consulta, ese cliente queda con ese
--    vendedor: si vuelve a escribir, le llega directo a él.
--    Los vendedores no ven la bolsa ni pueden tomar consultas.
--    Se puede volver al reparto automático desde Configuración.
-- 2) Números censurados
--    Para quien no ve teléfonos (vendedores), los números que aparezcan
--    dentro de los mensajes se reemplazan por «[número oculto]»: en el
--    chat, en la vista previa de la bandeja, en los avisos al celular y
--    en el chat exportado.
-- =====================================================================

insert into public.ajustes(clave, valor) values ('reparto', '"gerencia"') on conflict (clave) do nothing;

create or replace function public.reparto_manual() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.ajuste('reparto') #>> '{}', 'gerencia') = 'gerencia'
$$;

create or replace function public.guardar_reparto(p_modo text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  if p_modo not in ('gerencia', 'automatico') then perform public.falla('Modo de reparto inválido.'); end if;
  insert into public.ajustes(clave, valor) values ('reparto', to_jsonb(p_modo))
  on conflict (clave) do update set valor = excluded.valor;
  return p_modo;
end $$;

-- ---------------------------------------------------------------------
-- Censura de números dentro de los textos
-- ---------------------------------------------------------------------
-- Tapa secuencias de 8 a 15 dígitos (con espacios, guiones, puntos o paréntesis
-- en el medio). Deja tranquilos precios («$ 45.000.000», «USD 38000»), cifras con
-- separador de miles («12.345.678») y fechas («11-12-2026»).
create or replace function public.censurar_telefonos(p_txt text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare res text := p_txt; m text[]; num text; dig int;
begin
  if p_txt is null or p_txt !~ '\d{2}' then return p_txt; end if;
  for m in select regexp_matches(p_txt,
             '((?:u\$s|us\$|usd|ars|\$)[[:space:]]*)?(\+?\(?\d(?:[[:space:]().-]{0,3}\d){7,})', 'gi') loop
    num := m[2];
    continue when m[1] is not null;                                   -- es un precio
    continue when num ~ '^\d{1,3}([.,]\d{3})+$';                     -- miles con separador
    continue when num ~ '^\d{1,2}[-.]\d{1,2}[-.]\d{2,4}$';            -- fecha
    dig := length(regexp_replace(num, '\D', '', 'g'));
    continue when dig < 8 or dig > 15;
    res := replace(res, num, '[número oculto]');
  end loop;
  return res;
end $$;

-- Texto tal cual para quien ve teléfonos; censurado para el resto
create or replace function public.texto_para(p_user uuid, p_txt text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_txt is null or public.ve_telefono(p_user) then p_txt else public.censurar_telefonos(p_txt) end
$$;

-- Mensajes del chat (ficha y «ver mensajes anteriores»)
create or replace function public.msg_json(m public.mensajes) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.id, 'direccion', m.direccion, 'tipo', m.tipo, 'cuerpo', public.texto_para(auth.uid(), m.cuerpo),
    'media_id', m.media_id, 'estado', m.estado, 'error', m.error, 'created_at', public.ms(m.created_at),
    'autor', (select u.nombre from public.perfiles u where u.id = m.user_id))
$$;

-- Fila de la bandeja: la vista previa del último mensaje también va censurada
create or replace function public.fila_lead(l public.leads) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'estado', l.estado, 'etapa', l.etapa, 'resultado', l.resultado, 'monto_usd', l.monto_usd,
    'origen', l.origen, 'motivo_asignacion', l.motivo_asignacion, 'asignado_a', l.asignado_a,
    'vence_at', public.ms(l.vence_at), 'created_at', public.ms(l.created_at), 'ultimo_in_at', public.ms(l.ultimo_in_at),
    'ultimo_out_at', public.ms(l.ultimo_out_at), 'no_leidos', l.no_leidos, 'primera_respuesta_at', public.ms(l.primera_respuesta_at),
    'nombre', c.nombre, 'wa_id', case when public.ve_telefono(auth.uid()) then c.wa_id end, 'telefono', case when public.ve_telefono(auth.uid()) then c.telefono end, 'contacto_id', c.id, 'provincia', c.provincia, 'localidad', c.localidad,
    'producto', p.nombre, 'producto_codigo', p.codigo, 'producto_id', l.producto_id, 'asignado_nombre', u.nombre,
    'ultimo_texto', public.texto_para(auth.uid(), m.cuerpo), 'ultimo_tipo', m.tipo, 'ultimo_dir', m.direccion,
    'linea_id', l.linea_id, 'linea', li.nombre,
    'equipo_no_leidos', case when auth.uid() is null then 0 else public.equipo_no_leidos(l.id, auth.uid()) end)
  from public.contactos c
  left join public.catalogo p on p.id = l.producto_id
  left join public.perfiles u on u.id = l.asignado_a
  left join public.lineas li on li.id = l.linea_id
  left join lateral (select cuerpo, tipo, direccion from public.mensajes x where x.lead_id = l.id and x.direccion <> 'nota'
                     order by x.created_at desc, x.id desc limit 1) m on true
  where c.id = l.contacto_id
$$;

-- Guardar chat: mismo criterio
create or replace function public.exportar_chat(p_lead bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads; c public.contactos; ve boolean;
begin
  l := public.exigir_ver(me.id, p_lead);
  select * into c from public.contactos where id = l.contacto_id;
  ve := public.ve_telefono(me.id);
  perform public.log_evento(l.id, 'chat_guardado', me.id, null);
  return jsonb_build_object(
    'lead_id', l.id, 'generado', public.ms(now()), 'generado_por', me.nombre,
    'cliente', coalesce(c.nombre, 'Cliente sin nombre'),
    'telefono', case when ve then '+' || c.wa_id end,
    'ubicacion', nullif(concat_ws(', ', c.localidad, c.provincia), ''),
    'producto', (select nombre from public.catalogo where id = l.producto_id),
    'origen', l.origen, 'estado', l.estado, 'resultado', l.resultado,
    'vendedor', (select nombre from public.perfiles where id = l.asignado_a),
    'creado', public.ms(l.created_at),
    'mensajes', (select coalesce(jsonb_agg(jsonb_build_object('direccion', m.direccion, 'tipo', m.tipo,
                   'cuerpo', case when ve then m.cuerpo else public.censurar_telefonos(m.cuerpo) end,
                   'created_at', public.ms(m.created_at), 'autor', u.nombre) order by m.created_at, m.id), '[]')
                 from (select * from public.mensajes x where x.lead_id = l.id order by x.created_at, x.id limit 20000) m
                 left join public.perfiles u on u.id = m.user_id));
end $$;

-- La tabla de mensajes ya no se puede leer directo (solo por las funciones, que censuran).
-- Realtime sigue avisando qué consulta cambió.
revoke select on public.mensajes from authenticated;
grant select (id, lead_id, direccion, tipo, estado, created_at) on public.mensajes to authenticated;

-- ---------------------------------------------------------------------
-- Visibilidad: con reparto por gerencia, los vendedores no ven «Sin asignar»
-- ---------------------------------------------------------------------
create or replace function public.puede_ver(p_user uuid, l public.leads) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.perfiles p where p.id = p_user and p.activo and
    (p.rol = 'admin' or l.asignado_a = p_user or (l.estado = 'pendiente' and not public.reparto_manual())))
$$;

-- Destino de una consulta nueva: con reparto por gerencia, solo el vendedor que gerencia le asignó al cliente
alter function public.destino_inicial(public.contactos) rename to destino_automatico;
create or replace function public.destino_inicial(c public.contactos) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.perfiles;
begin
  if not public.reparto_manual() then return public.destino_automatico(c); end if;
  if c.vendedor_fijo is not null then
    select * into u from public.perfiles where id = c.vendedor_fijo and activo;
    if u.id is not null then return jsonb_build_object('user', u.id, 'motivo', 'cliente asignado'); end if;
  end if;
  return null;
end $$;

create or replace function public.procesar_entrante(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.contactos; l public.leads; dest jsonb; nuevo boolean := false; manual boolean := public.reparto_manual();
  ts timestamptz := coalesce(to_timestamp((p->>'ts')::numeric / 1000), now());
  preview text; b jsonb; tit text; ln public.lineas; vend public.perfiles;
begin
  if p->>'msg_id' is not null and exists (select 1 from public.mensajes where wa_msg_id = p->>'msg_id') then
    return jsonb_build_object('duplicado', true);
  end if;
  if coalesce(p->>'tipo', 'text') = 'reaction' then return jsonb_build_object('ignorado', true); end if;

  insert into public.contactos(wa_id, telefono, nombre)
  values (p->>'wa_id', public.telefono_nacional(p->>'wa_id'), nullif(p->>'nombre', ''))
  on conflict (wa_id) do update set nombre = coalesce(public.contactos.nombre, excluded.nombre)
  returning * into c;
  perform 1 from public.contactos where id = c.id for update;

  ln := public.linea_para(p->>'phone_number_id', p->>'display_phone');
  select * into l from public.leads where contacto_id = c.id and estado <> 'cerrado' and linea_id is not distinct from ln.id
  order by id desc limit 1;
  if l.id is null then
    nuevo := true;
    dest := public.destino_inicial(c);
    -- Reparto automático: el vendedor de la línea atiende, salvo que el cliente tenga un vendedor fijo
    if not manual and coalesce(dest->>'motivo', '') <> 'cliente asignado' and ln.vendedor_id is not null then
      select * into vend from public.perfiles where id = ln.vendedor_id and activo;
      if vend.id is not null then dest := jsonb_build_object('user', vend.id, 'motivo', 'línea ' || ln.nombre); end if;
    end if;
    insert into public.leads(contacto_id, linea_id, producto_id, origen, referral, estado, motivo_asignacion, asignado_a, asignado_at, vence_at, created_at)
    values (c.id, ln.id, (p->>'producto_id')::int, coalesce(nullif(p->>'origen', ''), 'Directo (sin link)'), p->'referral',
            case when dest is null then 'pendiente' else 'asignado' end, dest->>'motivo', (dest->>'user')::uuid,
            case when dest is null then null else now() end, public.vencimiento(now(), public.minutos_respuesta()), now())
    returning * into l;
    perform public.log_evento(l.id, 'creado', null, jsonb_build_object('origen', l.origen,
      'producto', (select nombre from public.catalogo where id = l.producto_id), 'deteccion', p->>'deteccion')::text);
    if dest is not null then perform public.log_evento(l.id, 'asignado', (dest->>'user')::uuid, dest->>'motivo'); end if;
  end if;

  insert into public.mensajes(lead_id, direccion, tipo, cuerpo, media_id, wa_msg_id, created_at)
  values (l.id, 'in', coalesce(p->>'tipo', 'text'), p->>'cuerpo', p->>'media_id', p->>'msg_id', ts);
  update public.leads set ultimo_in_at = ts, no_leidos = no_leidos + 1 where id = l.id returning * into l;

  -- Los avisos al celular nunca llevan números
  preview := public.censurar_telefonos(case when coalesce(p->>'tipo', 'text') = 'text' then left(coalesce(p->>'cuerpo', ''), 120)
                  else '[' || (p->>'tipo') || '] ' || coalesce(p->>'cuerpo', '') end);
  tit := public.titulo_lead(l.id) || case when ln.id is not null and (select count(*) from public.lineas where activa) > 1 then ' · ' || ln.nombre else '' end;
  if nuevo and l.estado = 'pendiente' then
    if manual then
      perform public.notificar(public.admins(), '🛥️ Nueva consulta — asignala', tit || E'\n' || preview, '/#lead/' || l.id, 'lead-' || l.id);
    else
      perform public.notificar(public.receptores(), '🛥️ Nueva consulta — tomala', tit || E'\n' || preview, '/#lead/' || l.id, 'lead-' || l.id);
    end if;
  elsif nuevo then
    perform public.notificar(array[l.asignado_a], '🛥️ Consulta para vos (' || l.motivo_asignacion || ')', tit || E'\n' || preview, '/#lead/' || l.id, 'lead-' || l.id);
  elsif l.estado = 'asignado' then
    perform public.notificar(array[l.asignado_a], '💬 ' || tit, preview, '/#lead/' || l.id, 'lead-' || l.id);
  else
    perform public.notificar(case when manual then public.admins() else public.receptores() end, '💬 ' || tit, preview, '/#lead/' || l.id, 'lead-' || l.id);
  end if;

  b := public.ajuste('bienvenida');
  return jsonb_build_object('lead_id', l.id, 'nuevo', nuevo, 'estado', l.estado, 'wa_id', c.wa_id, 'phone_number_id', ln.phone_number_id,
    'bienvenida', case when nuevo and coalesce((b->>'activo')::boolean, false) and coalesce(b->>'texto', '') <> '' then b->>'texto' end);
end $$;

-- Tomar: con reparto por gerencia, solo gerencia
create or replace function public.tomar_lead(p_lead bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo();
begin
  if public.reparto_manual() and me.rol <> 'admin' then perform public.falla('Las consultas las asigna gerencia.'); end if;
  perform public.tomar_lead_de(p_lead, me.id);
end $$;

-- Devolver: con reparto por gerencia vuelve a «Sin asignar» y le avisa a gerencia
create or replace function public.liberar_lead(p_lead bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads;
begin
  l := public.exigir_ver(me.id, p_lead);
  if l.estado <> 'asignado' then perform public.falla('El lead no está asignado.'); end if;
  if me.rol <> 'admin' and l.asignado_a <> me.id then perform public.falla('No es tuyo.'); end if;
  update public.leads set estado = 'pendiente', asignado_a = null, asignado_at = null, motivo_asignacion = null,
    vence_at = public.vencimiento(now(), public.minutos_respuesta()), alerta_pool_enviada = false
  where id = p_lead;
  perform public.log_evento(p_lead, 'liberado', me.id);
  if public.reparto_manual() then
    -- El cliente deja de estar ubicado con ese vendedor
    update public.contactos set vendedor_fijo = null where id = l.contacto_id and vendedor_fijo = l.asignado_a;
    perform public.notificar(array(select unnest(public.admins()) except select me.id), '🔄 ' || me.nombre || ' devolvió una consulta — asignala',
      public.titulo_lead(p_lead), '/#lead/' || p_lead, 'lead-' || p_lead);
  else
    perform public.notificar(array(select unnest(public.receptores()) except select me.id), '🔄 Consulta liberada — tomala',
      public.titulo_lead(p_lead), '/#lead/' || p_lead, 'lead-' || p_lead);
  end if;
end $$;

-- Cuando gerencia ubica una consulta, el cliente queda con ese vendedor
create or replace function public.fijar_cliente_al_asignar() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.motivo_asignacion = 'reasignado' and new.asignado_a is not null
     and new.asignado_a is distinct from old.asignado_a and public.reparto_manual() then
    update public.contactos set vendedor_fijo = new.asignado_a where id = new.contacto_id and vendedor_fijo is distinct from new.asignado_a;
  end if;
  return new;
end $$;
drop trigger if exists leads_fijar_cliente on public.leads;
create trigger leads_fijar_cliente after update of asignado_a on public.leads
  for each row execute function public.fijar_cliente_al_asignar();

-- Reloj: con reparto por gerencia, si el vendedor no responde a tiempo la consulta
-- sigue siendo suya y se le avisa a gerencia (que decide si la pasa a otro)
create or replace function public.tick(p_ahora timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  minutos int := public.minutos_respuesta(); l public.leads; prev public.perfiles; n_lib int := 0; n_al int := 0;
  manual boolean := public.reparto_manual();
begin
  for l in select * from public.leads where estado = 'asignado' and primera_respuesta_at is null
           and vence_at is not null and vence_at <= p_ahora for update skip locked loop
    select * into prev from public.perfiles where id = l.asignado_a;
    if manual then
      update public.leads set vence_at = null where id = l.id;
      perform public.log_evento(l.id, 'liberado_timeout', prev.id,
        coalesce(prev.nombre, '?') || ' no respondió en ' || minutos || ' min · sigue asignada, se avisó a gerencia');
      perform public.notificar(public.admins(), '⏰ ' || coalesce(prev.nombre, 'Un vendedor') || ' no respondió en ' || minutos || ' min',
        public.titulo_lead(l.id) || ' — ¿se la pasás a otro?', '/#lead/' || l.id, 'alerta-' || l.id);
    else
      update public.leads set estado = 'pendiente', asignado_a = null, asignado_at = null, motivo_asignacion = null,
        vence_at = public.vencimiento(p_ahora, minutos), alerta_pool_enviada = false where id = l.id;
      perform public.log_evento(l.id, 'liberado_timeout', prev.id, coalesce(prev.nombre, '?') || ' no respondió en ' || minutos || ' min');
      perform public.notificar(array(select unnest(public.receptores()) except select prev.id),
        '⏰ Sin respuesta de ' || coalesce(prev.nombre, 'vendedor') || ' — tomala', public.titulo_lead(l.id), '/#lead/' || l.id, 'lead-' || l.id);
      perform public.notificar(public.admins(), '⏰ ' || coalesce(prev.nombre, 'Un vendedor') || ' no respondió en ' || minutos || ' min',
        public.titulo_lead(l.id) || ' volvió a la bolsa.', '/#lead/' || l.id, 'alerta-' || l.id);
    end if;
    n_lib := n_lib + 1;
  end loop;

  for l in select * from public.leads where estado = 'pendiente' and not alerta_pool_enviada
           and vence_at is not null and vence_at <= p_ahora for update skip locked loop
    update public.leads set alerta_pool_enviada = true where id = l.id;
    perform public.log_evento(l.id, 'alerta_gerencia', null, case when manual then 'Sin asignar hace ' else 'Nadie la tomó en ' end || minutos || ' min');
    perform public.notificar(public.admins(), case when manual then '🚨 Consulta sin asignar hace ' else '🚨 Consulta sin atender hace ' end || minutos || ' min',
      public.titulo_lead(l.id), '/#lead/' || l.id, 'alerta-' || l.id);
    n_al := n_al + 1;
  end loop;
  return jsonb_build_object('liberados', n_lib, 'alertas', n_al);
end $$;

-- Bandeja: con reparto por gerencia, «Sin asignar» es solo de gerencia
alter function public.listar_leads(text, text, bigint, bigint, int, int) rename to listar_leads_base;
create or replace function public.listar_leads(p_vista text default 'pool', p_q text default '',
  p_antes bigint default null, p_antes_id bigint default null, p_limite int default 60, p_linea int default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); r jsonb;
begin
  if not public.reparto_manual() or me.rol = 'admin' then
    return public.listar_leads_base(p_vista, p_q, p_antes, p_antes_id, p_limite, p_linea);
  end if;
  if p_vista = 'pool' then
    r := public.listar_leads_base('mios', p_q, null, null, 1, p_linea);
    r := r || jsonb_build_object('leads', '[]'::jsonb, 'hay_mas', false);
  else
    r := public.listar_leads_base(p_vista, p_q, p_antes, p_antes_id, p_limite, p_linea);
  end if;
  return jsonb_set(r, '{counts,pool}', '0');
end $$;
alter function public.listar_leads(text, text, bigint, bigint, int, int) set jit = off;

-- Configuración: el modo de reparto (lo necesitan todos para armar la pantalla)
alter function public.mi_config() rename to mi_config_video;
create or replace function public.mi_config() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.mi_config_video() || jsonb_build_object('reparto', case when public.reparto_manual() then 'gerencia' else 'automatico' end)
$$;

-- ---------------------------------------------------------------------
-- WhatsApp de cada usuario del equipo (para mandarle su acceso)
-- ---------------------------------------------------------------------
alter table public.perfiles add column if not exists telefono text;

create or replace function public.guardar_telefono_usuario(p_user uuid, p_tel text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare d text := regexp_replace(coalesce(p_tel, ''), '\D', '', 'g');
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  if not exists (select 1 from public.perfiles where id = p_user) then perform public.falla('No existe.'); end if;
  if d = '' then d := null;
  else
    d := regexp_replace(d, '^0', '');                          -- 0376… → 376…
    if length(d) = 10 then d := '549' || d;                    -- celular argentino sin código de país
    elsif d ~ '^54[^9]' and length(d) = 12 then d := '549' || substr(d, 3);
    end if;
    if length(d) < 10 or length(d) > 15 then perform public.falla('Número inválido: poné código de área y número, por ejemplo 3764 123456.'); end if;
  end if;
  update public.perfiles set telefono = d where id = p_user;
  return d;
end $$;

create or replace function public.admin_usuarios() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'usuario', usuario, 'rol', rol,
            'recibe_leads', recibe_leads, 'activo', activo, 'link_video', link_video, 'telefono', telefono)
            order by activo desc, rol desc, nombre), '[]') from public.perfiles);
end $$;

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
revoke all on function public.reparto_manual(), public.guardar_reparto(text), public.censurar_telefonos(text), public.texto_para(uuid, text),
  public.destino_automatico(public.contactos), public.destino_inicial(public.contactos), public.fijar_cliente_al_asignar(),
  public.listar_leads_base(text, text, bigint, bigint, int, int), public.listar_leads(text, text, bigint, bigint, int, int),
  public.mi_config_video(), public.mi_config() from public, anon, authenticated;
grant execute on function public.reparto_manual(), public.guardar_reparto(text), public.censurar_telefonos(text), public.texto_para(uuid, text),
  public.destino_automatico(public.contactos), public.destino_inicial(public.contactos), public.fijar_cliente_al_asignar(),
  public.listar_leads_base(text, text, bigint, bigint, int, int), public.listar_leads(text, text, bigint, bigint, int, int),
  public.mi_config_video(), public.mi_config() to service_role;
grant execute on function public.guardar_reparto(text), public.listar_leads(text, text, bigint, bigint, int, int), public.mi_config() to authenticated;
revoke all on function public.guardar_telefono_usuario(uuid, text) from public, anon;
grant execute on function public.guardar_telefono_usuario(uuid, text) to authenticated, service_role;
-- puede_ver lo usa la política de lectura de leads (Realtime): tiene que poder ejecutarla quien lee
grant execute on function public.reparto_manual() to authenticated;
