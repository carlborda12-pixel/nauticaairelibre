-- Varias líneas de WhatsApp (un número por provincia), cada una con su vendedor.
-- Una línea se crea sola cuando llega el primer mensaje a un número nuevo; gerencia le pone nombre y vendedor.

create table if not exists public.lineas (
  id serial primary key,
  nombre text not null,
  phone_number_id text unique,
  telefono text,
  vendedor_id uuid references public.perfiles on delete set null,
  activa boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.lineas enable row level security;
grant all on public.lineas to service_role;
grant usage, select on sequence public.lineas_id_seq to service_role;

alter table public.leads add column if not exists linea_id int references public.lineas on delete set null;
create index if not exists leads_linea_idx on public.leads(linea_id, estado);

-- Línea de un número de Meta; si es la primera vez que escribe alguien a ese número, la crea
create or replace function public.linea_para(p_phone_id text, p_display text default null) returns public.lineas
language plpgsql security definer set search_path = public, pg_temp as $$
declare ln public.lineas; tel text := nullif(regexp_replace(coalesce(p_display, ''), '\D', '', 'g'), '');
begin
  if coalesce(p_phone_id, '') = '' then return null; end if;
  select * into ln from public.lineas where phone_number_id = p_phone_id;
  if ln.id is null then
    insert into public.lineas(nombre, phone_number_id, telefono)
    values ('Línea ' || coalesce('+' || tel, p_phone_id), p_phone_id, tel)
    on conflict (phone_number_id) do update set telefono = coalesce(public.lineas.telefono, excluded.telefono)
    returning * into ln;
  elsif ln.telefono is null and tel is not null then
    update public.lineas set telefono = tel where id = ln.id returning * into ln;
  end if;
  return ln;
end $$;

create or replace function public.procesar_entrante(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.contactos; l public.leads; dest jsonb; nuevo boolean := false;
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
    -- El vendedor de la línea atiende, salvo que el cliente tenga un vendedor fijo
    if coalesce(dest->>'motivo', '') <> 'cliente asignado' and ln.vendedor_id is not null then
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

  preview := case when coalesce(p->>'tipo', 'text') = 'text' then left(coalesce(p->>'cuerpo', ''), 120)
                  else '[' || (p->>'tipo') || '] ' || coalesce(p->>'cuerpo', '') end;
  tit := public.titulo_lead(l.id) || case when ln.id is not null and (select count(*) from public.lineas where activa) > 1 then ' · ' || ln.nombre else '' end;
  if nuevo and l.estado = 'pendiente' then
    perform public.notificar(public.receptores(), '🛥️ Nueva consulta — tomala', tit || E'\n' || preview, '/#lead/' || l.id, 'lead-' || l.id);
  elsif nuevo then
    perform public.notificar(array[l.asignado_a], '🛥️ Consulta para vos (' || l.motivo_asignacion || ')', tit || E'\n' || preview, '/#lead/' || l.id, 'lead-' || l.id);
  elsif l.estado = 'asignado' then
    perform public.notificar(array[l.asignado_a], '💬 ' || tit, preview, '/#lead/' || l.id, 'lead-' || l.id);
  else
    perform public.notificar(public.receptores(), '💬 ' || tit, preview, '/#lead/' || l.id, 'lead-' || l.id);
  end if;

  b := public.ajuste('bienvenida');
  return jsonb_build_object('lead_id', l.id, 'nuevo', nuevo, 'estado', l.estado, 'wa_id', c.wa_id, 'phone_number_id', ln.phone_number_id,
    'bienvenida', case when nuevo and coalesce((b->>'activo')::boolean, false) and coalesce(b->>'texto', '') <> '' then b->>'texto' end);
end $$;

create or replace function public.procesar_eco(p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.contactos; l public.leads; ln public.lineas;
begin
  if p->>'msg_id' is not null and exists (select 1 from public.mensajes where wa_msg_id = p->>'msg_id') then return; end if;
  select * into c from public.contactos where wa_id = p->>'wa_id';
  if c.id is null then return; end if;
  ln := public.linea_para(p->>'phone_number_id', p->>'display_phone');
  select * into l from public.leads where contacto_id = c.id and estado <> 'cerrado' and linea_id is not distinct from ln.id
  order by id desc limit 1;
  if l.id is null then return; end if;
  insert into public.mensajes(lead_id, direccion, tipo, cuerpo, media_id, wa_msg_id, estado)
  values (l.id, 'out', coalesce(p->>'tipo', 'text'), p->>'cuerpo', p->>'media_id', p->>'msg_id', 'celular');
  update public.leads set ultimo_out_at = now(),
    vence_at = case when primera_respuesta_at is null then null else vence_at end,
    primera_respuesta_at = coalesce(primera_respuesta_at, now())
  where id = l.id;
  perform public.log_evento(l.id, 'respuesta_celular', null, 'Respondido desde la app del celular (sin vendedor identificado)');
end $$;

create or replace function public.reabrir_lead(p_lead bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads; otro bigint;
begin
  l := public.exigir_ver(me.id, p_lead);
  if l.estado <> 'cerrado' then perform public.falla('No está cerrado.'); end if;
  if me.rol <> 'admin' and l.asignado_a is distinct from me.id then perform public.falla('No es tuyo.'); end if;
  select id into otro from public.leads where contacto_id = l.contacto_id and estado <> 'cerrado' and linea_id is not distinct from l.linea_id;
  if otro is not null then perform public.falla('Ese cliente ya tiene otro lead abierto (#' || otro || ').'); end if;
  update public.leads set estado = case when asignado_a is null then 'pendiente' else 'asignado' end,
    resultado = null, monto_usd = null, cerrado_at = null where id = p_lead;
  perform public.log_evento(p_lead, 'reabierto', me.id);
end $$;

create or replace function public.preparar_envio(p_lead bigint, p_user uuid, p_plantilla boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.leads; c public.contactos;
begin
  l := public.exigir_ver(p_user, p_lead);
  if l.estado = 'cerrado' then perform public.falla('El lead está cerrado. Si el cliente vuelve a escribir se abre uno nuevo.'); end if;
  if p_plantilla then
    if not public.es_admin_id(p_user) and l.asignado_a is distinct from p_user then perform public.falla('Tomá el lead primero.'); end if;
  else
    if l.ultimo_in_at is null or l.ultimo_in_at < now() - interval '24 hours' then
      perform public.falla('Pasaron más de 24 h desde el último mensaje del cliente: WhatsApp solo permite escribirle con una plantilla aprobada.');
    end if;
    if l.estado = 'pendiente' then l := public.tomar_lead_de(p_lead, p_user); end if;  -- el primero que contesta se lo queda
  end if;
  select * into c from public.contactos where id = l.contacto_id;
  return jsonb_build_object('wa_id', c.wa_id, 'nombre', c.nombre, 'plantilla', public.ajuste('plantilla'),
    'phone_number_id', (select phone_number_id from public.lineas where id = l.linea_id));
end $$;

create or replace function public.fila_lead(l public.leads) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'estado', l.estado, 'etapa', l.etapa, 'resultado', l.resultado, 'monto_usd', l.monto_usd,
    'origen', l.origen, 'motivo_asignacion', l.motivo_asignacion, 'asignado_a', l.asignado_a,
    'vence_at', public.ms(l.vence_at), 'created_at', public.ms(l.created_at), 'ultimo_in_at', public.ms(l.ultimo_in_at),
    'ultimo_out_at', public.ms(l.ultimo_out_at), 'no_leidos', l.no_leidos, 'primera_respuesta_at', public.ms(l.primera_respuesta_at),
    'nombre', c.nombre, 'wa_id', case when public.ve_telefono(auth.uid()) then c.wa_id end, 'telefono', case when public.ve_telefono(auth.uid()) then c.telefono end, 'contacto_id', c.id, 'provincia', c.provincia, 'localidad', c.localidad,
    'producto', p.nombre, 'producto_codigo', p.codigo, 'producto_id', l.producto_id, 'asignado_nombre', u.nombre,
    'ultimo_texto', m.cuerpo, 'ultimo_tipo', m.tipo, 'ultimo_dir', m.direccion,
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

drop function if exists public.listar_leads(text, text, bigint, bigint, int);
create or replace function public.listar_leads(p_vista text default 'pool', p_q text default '',
  p_antes bigint default null, p_antes_id bigint default null, p_limite int default 60, p_linea int default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  me public.perfiles := public.yo(); q text := nullif(btrim(coalesce(p_q, '')), '');
  lim int := least(greatest(coalesce(p_limite, 60), 1), 300);
  -- cursor exacto en microsegundos (el campo «orden» de la última fila recibida)
  antes timestamptz := case when p_antes is not null then timestamptz 'epoch' + (p_antes::text || ' microseconds')::interval end;
  kexpr text; w text; consulta text; filas jsonb; hay_mas boolean;
begin
  if p_vista not in ('pool', 'mios', 'todos', 'cerrados') then perform public.falla('Vista inválida.'); end if;
  if p_vista = 'todos' and me.rol <> 'admin' then perform public.falla('Solo gerencia.'); end if;
  -- Cada vista con su propia consulta, para que use el índice que le corresponde
  kexpr := case when p_vista = 'cerrados' then 'l.cerrado_at' else 'coalesce(l.ultimo_in_at, l.created_at)' end;
  w := case p_vista
         when 'pool' then $w$l.estado = 'pendiente'$w$
         when 'mios' then $w$l.estado = 'asignado' and l.asignado_a = $1$w$
         when 'todos' then $w$l.estado <> 'cerrado'$w$
         else $w$l.estado = 'cerrado'$w$ || case when me.rol = 'admin' then '' else ' and l.asignado_a = $1' end end;
  if p_linea is not null then w := w || ' and l.linea_id = $7'; end if;
  if q is not null then
    w := w || $w$ and (l.contacto_id in (select c.id from public.contactos c
                         where c.nombre ilike '%' || $2 || '%' or ($6 and c.telefono like '%' || $2 || '%')
                            or c.provincia ilike '%' || $2 || '%' or c.localidad ilike '%' || $2 || '%')
                   or l.producto_id in (select p.id from public.catalogo p where p.nombre ilike '%' || $2 || '%'))$w$;
  end if;
  if antes is not null then
    w := w || format(' and (%s, l.id) < ($4, coalesce($5, 9223372036854775807))', kexpr);
  end if;
  consulta := format($c$
    select coalesce(jsonb_agg(public.fila_lead(t.l) || jsonb_build_object('orden', (extract(epoch from t.k) * 1000000)::bigint) order by t.k desc, (t.l).id desc)
                    filter (where t.n <= $3), '[]'),
           count(*) > $3
    from (select l, %1$s as k, row_number() over (order by %1$s desc, l.id desc) n
          from public.leads l where %2$s
          order by %1$s desc, l.id desc limit $3 + 1) t$c$, kexpr, w);
  execute consulta into filas, hay_mas using me.id, q, lim, antes, p_antes_id, public.ve_telefono(me.id), p_linea;
  return jsonb_build_object(
    'leads', filas,
    'hay_mas', hay_mas,
    'counts', jsonb_build_object(
      'pool', (select count(*) from public.leads where estado = 'pendiente' and (p_linea is null or linea_id = p_linea)),
      'mios', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id and (p_linea is null or linea_id = p_linea)),
      'mios_no_leidos', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id and no_leidos > 0 and (p_linea is null or linea_id = p_linea)),
      'todos', case when me.rol = 'admin' then (select count(*) from public.leads where estado <> 'cerrado' and (p_linea is null or linea_id = p_linea)) end),
    'ahora', public.ms(now()));
end $$;
alter function public.listar_leads(text, text, bigint, bigint, int, int) set jit = off;

-- Configuración del panel: suma las líneas
alter function public.mi_config() rename to mi_config_base;
create or replace function public.mi_config() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo();
begin
  return public.mi_config_base() || jsonb_build_object('lineas', (
    select coalesce(jsonb_agg(jsonb_build_object('id', li.id, 'nombre', li.nombre, 'telefono', li.telefono,
             'vendedor_id', li.vendedor_id, 'vendedor', u.nombre, 'activa', li.activa)
             || case when me.rol = 'admin' then jsonb_build_object('phone_number_id', li.phone_number_id) else '{}' end
           order by li.activa desc, li.nombre), '[]')
    from public.lineas li left join public.perfiles u on u.id = li.vendedor_id));
end $$;

-- Alta y edición de líneas (gerencia). Sin ID de Meta queda como línea de prueba para el simulador.
create or replace function public.guardar_linea(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ln public.lineas; nom text := nullif(left(btrim(coalesce(p->>'nombre', '')), 40), '');
  pid text := nullif(regexp_replace(coalesce(p->>'phone_number_id', ''), '[^A-Za-z0-9_-]', '', 'g'), '');
  tel text := nullif(regexp_replace(coalesce(p->>'telefono', ''), '\D', '', 'g'), '');
  vend uuid := nullif(p->>'vendedor_id', '')::uuid;
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  if vend is not null and not exists (select 1 from public.perfiles where id = vend and activo) then perform public.falla('Vendedor inválido.'); end if;
  if nullif(p->>'id', '') is null then
    if nom is null then perform public.falla('Poné un nombre a la línea, por ejemplo la provincia.'); end if;
    if pid is not null and exists (select 1 from public.lineas where phone_number_id = pid) then perform public.falla('Ese número ya está cargado.'); end if;
    insert into public.lineas(nombre, phone_number_id, telefono, vendedor_id) values (nom, pid, tel, vend) returning * into ln;
    if ln.phone_number_id is null then update public.lineas set phone_number_id = 'sim-' || ln.id where id = ln.id returning * into ln; end if;
  else
    select * into ln from public.lineas where id = (p->>'id')::int;
    if ln.id is null then perform public.falla('No existe esa línea.'); end if;
    update public.lineas set
      nombre = coalesce(nom, nombre),
      telefono = case when p ? 'telefono' then tel else telefono end,
      vendedor_id = case when p ? 'vendedor_id' then vend else vendedor_id end,
      activa = coalesce((p->>'activa')::boolean, activa)
    where id = ln.id returning * into ln;
  end if;
  return to_jsonb(ln);
end $$;

-- Métricas: suma el detalle por línea
alter function public.metricas(date, date) rename to metricas_base;
create or replace function public.metricas(p_desde date default null, p_hasta date default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r jsonb := public.metricas_base(p_desde, p_hasta); d timestamptz; h timestamptz;
begin
  select x.d, x.h into d, h from public.rango_local(p_desde, p_hasta) x;
  return r || jsonb_build_object('porLinea', (
    select coalesce(jsonb_agg(jsonb_build_object('nombre', k, 'leads', n, 'atendidos', a, 'vendidos', v, 'monto_usd', m, 'respuesta_mediana_min', rm) order by n desc), '[]')
    from (select coalesce(li.nombre, 'Sin línea') k, count(*) n, count(*) filter (where l.primera_respuesta_at is not null) a,
                 count(*) filter (where l.resultado = 'vendido') v, coalesce(sum(l.monto_usd) filter (where l.resultado = 'vendido'), 0) m,
                 round((percentile_cont(0.5) within group (order by extract(epoch from (l.primera_respuesta_at - l.created_at)) / 60))::numeric, 1) rm
          from public.leads l left join public.lineas li on li.id = l.linea_id
          where l.created_at >= d and l.created_at < h
          group by 1) s));
end $$;
alter function public.metricas(date, date) set jit = off;

-- Número de Meta desde el que se atiende una consulta (null = el número único configurado en los secretos)
create or replace function public.phone_de_lead(p_lead bigint) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select li.phone_number_id from public.leads l join public.lineas li on li.id = l.linea_id where l.id = p_lead
$$;

-- Permisos
revoke all on function public.phone_de_lead(bigint), public.linea_para(text, text), public.mi_config_base(), public.mi_config(), public.guardar_linea(jsonb),
  public.metricas_base(date, date), public.metricas(date, date), public.listar_leads(text, text, bigint, bigint, int, int),
  public.procesar_entrante(jsonb), public.procesar_eco(jsonb), public.reabrir_lead(bigint), public.preparar_envio(bigint, uuid, boolean),
  public.fila_lead(public.leads) from public, anon, authenticated;
grant execute on function public.phone_de_lead(bigint), public.linea_para(text, text), public.mi_config_base(), public.mi_config(), public.guardar_linea(jsonb),
  public.metricas_base(date, date), public.metricas(date, date), public.listar_leads(text, text, bigint, bigint, int, int),
  public.procesar_entrante(jsonb), public.procesar_eco(jsonb), public.reabrir_lead(bigint), public.preparar_envio(bigint, uuid, boolean),
  public.fila_lead(public.leads) to service_role;
grant execute on function public.mi_config(), public.guardar_linea(jsonb), public.metricas(date, date),
  public.listar_leads(text, text, bigint, bigint, int, int), public.reabrir_lead(bigint) to authenticated;

notify pgrst, 'reload schema';
