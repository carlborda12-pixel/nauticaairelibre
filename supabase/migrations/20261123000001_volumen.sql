-- =====================================================================
-- Volumen: que el sistema siga rápido con años de consultas y muchos
-- vendedores.
--  * Búsqueda con índices de trigramas (nombre, teléfono, provincia,
--    localidad, embarcación).
--  * Bandeja paginada ("Cargar más") con índices por orden de la lista.
--  * Chat paginado: se cargan los últimos 150 mensajes y el resto a pedido.
--  * Métricas sin recorridos repetidos (un año de datos en milisegundos).
--  * Multimedia guardada en Storage: no se pierde cuando vence en Meta.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

do $$
declare s text;
begin
  select n.nspname into s from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm';
  execute format('create index if not exists contactos_nombre_trgm on public.contactos using gin (nombre %I.gin_trgm_ops)', s);
  execute format('create index if not exists contactos_telefono_trgm on public.contactos using gin (telefono %I.gin_trgm_ops)', s);
  execute format('create index if not exists contactos_provincia_trgm on public.contactos using gin (provincia %I.gin_trgm_ops)', s);
  execute format('create index if not exists contactos_localidad_trgm on public.contactos using gin (localidad %I.gin_trgm_ops)', s);
  execute format('create index if not exists catalogo_nombre_trgm on public.catalogo using gin (nombre %I.gin_trgm_ops)', s);
end $$;

create index if not exists leads_abiertos_orden_idx on public.leads ((coalesce(ultimo_in_at, created_at)) desc, id desc) where estado <> 'cerrado';
create index if not exists leads_cerrados_orden_idx on public.leads (cerrado_at desc, id desc) where estado = 'cerrado';
create index if not exists leads_asignado_estado_idx on public.leads (asignado_a, estado);
create index if not exists leads_producto_idx on public.leads (producto_id);
create index if not exists mensajes_lead_orden_idx on public.mensajes (lead_id, created_at desc, id desc);
create index if not exists mensajes_media_idx on public.mensajes (media_id) where media_id is not null;
drop index if exists public.mensajes_lead_idx;

-- ---------------------------------------------------------------------
-- Bandeja paginada
-- ---------------------------------------------------------------------
drop function if exists public.listar_leads(text, text);
create or replace function public.listar_leads(p_vista text default 'pool', p_q text default '',
  p_antes bigint default null, p_antes_id bigint default null, p_limite int default 60) returns jsonb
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
  if q is not null then
    w := w || $w$ and (l.contacto_id in (select c.id from public.contactos c
                         where c.nombre ilike '%' || $2 || '%' or c.telefono like '%' || $2 || '%'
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
  execute consulta into filas, hay_mas using me.id, q, lim, antes, p_antes_id;
  return jsonb_build_object(
    'leads', filas,
    'hay_mas', hay_mas,
    'counts', jsonb_build_object(
      'pool', (select count(*) from public.leads where estado = 'pendiente'),
      'mios', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id),
      'mios_no_leidos', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id and no_leidos > 0),
      'todos', case when me.rol = 'admin' then (select count(*) from public.leads where estado <> 'cerrado') end),
    'ahora', public.ms(now()));
end $$;

-- ---------------------------------------------------------------------
-- Chat paginado
-- ---------------------------------------------------------------------
create or replace function public.msg_json(m public.mensajes) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.id, 'direccion', m.direccion, 'tipo', m.tipo, 'cuerpo', m.cuerpo,
    'media_id', m.media_id, 'estado', m.estado, 'error', m.error, 'created_at', public.ms(m.created_at),
    'autor', (select u.nombre from public.perfiles u where u.id = m.user_id))
$$;

-- Igual que antes, pero devuelve solo los últimos 150 mensajes (y si hay más)
create or replace function public.ver_lead(p_lead bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads; c jsonb; hist jsonb := '[]'; visto boolean;
begin
  l := public.exigir_ver(me.id, p_lead);
  visto := l.no_leidos > 0 and l.estado = 'asignado' and l.asignado_a = me.id;
  select to_jsonb(x) || jsonb_build_object('titular_nombre', u.nombre, 'created_at', public.ms(x.created_at),
           'ultima_actividad', public.ms(x.ultima_actividad),
           'telefono_fmt', case when length(x.telefono) = 10
             then substr(x.telefono, 1, 3) || ' ' || substr(x.telefono, 4, 3) || '-' || substr(x.telefono, 7) else x.telefono end)
  into c from public.contactos x left join public.perfiles u on u.id = x.titular_id where x.id = l.contacto_id;
  if me.rol = 'admin' or l.asignado_a = me.id then
    select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'created_at', public.ms(o.created_at), 'estado', o.estado,
             'resultado', o.resultado, 'monto_usd', o.monto_usd, 'producto', p.nombre, 'vendedor', u.nombre) order by o.id desc), '[]')
    into hist from public.leads o left join public.catalogo p on p.id = o.producto_id left join public.perfiles u on u.id = o.asignado_a
    where o.contacto_id = l.contacto_id and o.id <> l.id;
  end if;
  return jsonb_build_object(
    'lead', public.fila_lead(l) || jsonb_build_object('referral', l.referral, 'primera_respuesta_por', l.primera_respuesta_por),
    'contacto', c,
    'mensajes', (select coalesce(jsonb_agg(public.msg_json(t.m) order by (t.m).created_at, (t.m).id), '[]')
                 from (select x as m from public.mensajes x where x.lead_id = l.id order by x.created_at desc, x.id desc limit 150) t),
    'mensajes_hay_mas', (select count(*) > 150 from (select 1 from public.mensajes x where x.lead_id = l.id limit 151) t),
    'eventos', (select coalesce(jsonb_agg(jsonb_build_object('tipo', e.tipo, 'detalle', e.detalle, 'created_at', public.ms(e.created_at),
                   'usuario', u.nombre) order by e.id), '[]')
                from public.eventos e left join public.perfiles u on u.id = e.user_id where e.lead_id = l.id),
    'historial', hist,
    'ahora', public.ms(now()),
    'ventana_abierta', l.ultimo_in_at is not null and l.ultimo_in_at > now() - interval '24 hours',
    'marcar_leido', visto);
end $$;


create or replace function public.mensajes_anteriores(p_lead bigint, p_antes_id bigint, p_limite int default 150) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads; ref public.mensajes; lim int := least(greatest(coalesce(p_limite, 150), 1), 500);
  lista jsonb; hay boolean;
begin
  l := public.exigir_ver(me.id, p_lead);
  select * into ref from public.mensajes where id = p_antes_id and lead_id = l.id;
  if ref.id is null then perform public.falla('Mensaje de referencia inválido.'); end if;
  select coalesce(jsonb_agg(public.msg_json(t.m) order by (t.m).created_at, (t.m).id) filter (where t.n <= lim), '[]'), count(*) > lim
  into lista, hay
  from (select x as m, row_number() over (order by x.created_at desc, x.id desc) n
        from public.mensajes x
        where x.lead_id = l.id and (x.created_at, x.id) < (ref.created_at, ref.id)
        order by x.created_at desc, x.id desc limit lim + 1) t;
  return jsonb_build_object('mensajes', lista, 'hay_mas', hay);
end $$;

-- ---------------------------------------------------------------------
-- Métricas: mismas cifras, agregadas en una sola pasada
-- ---------------------------------------------------------------------
create or replace function public.metricas(p_desde date default null, p_hasta date default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); d timestamptz; h timestamptz;
  tz text := coalesce(public.ajuste('zona_horaria') #>> '{}', 'America/Argentina/Buenos_Aires'); res jsonb;
begin
  if me.rol <> 'admin' then perform public.falla('Solo gerencia/administración.'); end if;
  select r.d, r.h into d, h from public.rango_local(p_desde, p_hasta) r;

  create temp table _l on commit drop as
    select l.*, p.nombre as producto, p.categoria, c.provincia, c.localidad,
           extract(epoch from (l.primera_respuesta_at - l.created_at)) / 60 as resp_min
    from public.leads l left join public.catalogo p on p.id = l.producto_id
    join public.contactos c on c.id = l.contacto_id
    where l.created_at >= d and l.created_at < h;
  create temp table _e on commit drop as
    select tipo, user_id, lead_id from public.eventos
    where created_at >= d and created_at < h and tipo in ('liberado_timeout', 'alerta_gerencia', 'tomado');
  analyze _l; analyze _e;

  select jsonb_build_object(
    'desde', public.ms(d), 'hasta', public.ms(h),
    'totales', (select jsonb_build_object(
        'leads', count(*),
        'atendidos', count(*) filter (where primera_respuesta_at is not null),
        'sin_atender_ahora', count(*) filter (where estado = 'pendiente'),
        'vendidos', count(*) filter (where resultado = 'vendido'),
        'monto_usd', coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0),
        'perdidos', count(*) filter (where resultado = 'perdido'),
        'conversion', case when count(*) > 0 then (count(*) filter (where resultado = 'vendido'))::numeric / count(*) else 0 end,
        'respuesta_mediana_min', round((percentile_cont(0.5) within group (order by resp_min))::numeric, 1),
        'respuesta_promedio_min', round(avg(resp_min)::numeric, 1),
        'alertas_gerencia', (select count(*) from _e where tipo = 'alerta_gerencia'),
        'timeouts', (select count(*) from _e where tipo = 'liberado_timeout')) from _l),
    'porVendedor', (
      with a as (
        select asignado_a uid, count(*) leads, count(*) filter (where estado = 'asignado') abiertos,
               count(*) filter (where resultado = 'vendido') vendidos,
               coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0) monto
        from _l where asignado_a is not null group by 1),
      r as (
        select primera_respuesta_por uid, count(*) respondidos,
               round((percentile_cont(0.5) within group (order by
                 extract(epoch from (primera_respuesta_at - case when asignado_at is not null and asignado_at <= primera_respuesta_at then asignado_at else created_at end)) / 60))::numeric, 1) med
        from _l where primera_respuesta_por is not null group by 1),
      e as (
        select user_id uid, count(*) filter (where tipo = 'tomado') tomados, count(*) filter (where tipo = 'liberado_timeout') timeouts
        from _e where user_id is not null group by 1)
      select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'nombre', u.nombre, 'rol', u.rol,
               'leads', coalesce(a.leads, 0), 'tomados', coalesce(e.tomados, 0), 'respondidos', coalesce(r.respondidos, 0),
               'respuesta_mediana_min', r.med, 'timeouts', coalesce(e.timeouts, 0), 'abiertos', coalesce(a.abiertos, 0),
               'vendidos', coalesce(a.vendidos, 0), 'monto_usd', coalesce(a.monto, 0),
               'conversion', case when coalesce(a.leads, 0) > 0 then a.vendidos::numeric / a.leads else 0 end) order by u.nombre), '[]')
      from public.perfiles u left join a on a.uid = u.id left join r on r.uid = u.id left join e on e.uid = u.id
      where (u.rol = 'vendedor' and u.activo) or a.uid is not null or r.uid is not null),
    'porOrigen', (select coalesce(jsonb_agg(jsonb_build_object('nombre', k, 'leads', n, 'vendidos', v, 'monto_usd', m) order by n desc), '[]')
        from (select coalesce(origen, 'Sin identificar') k, count(*) n, count(*) filter (where resultado = 'vendido') v,
                     coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0) m from _l group by 1) s),
    'porProvincia', (select coalesce(jsonb_agg(jsonb_build_object('nombre', k, 'leads', n, 'vendidos', v, 'monto_usd', m) order by n desc), '[]')
        from (select coalesce(provincia, 'Sin identificar') k, count(*) n, count(*) filter (where resultado = 'vendido') v,
                     coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0) m from _l group by 1) s),
    'porLocalidad', (select coalesce(jsonb_agg(jsonb_build_object('nombre', k, 'leads', n, 'vendidos', v, 'monto_usd', m) order by n desc), '[]')
        from (select case when localidad is null then coalesce(provincia, 'Sin identificar')
                            when provincia is null or provincia = localidad then localidad
                            else localidad || ' (' || provincia || ')' end k, count(*) n,
                     count(*) filter (where resultado = 'vendido') v,
                     coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0) m from _l group by 1 order by 2 desc limit 15) s),
    'porProducto', (select coalesce(jsonb_agg(jsonb_build_object('nombre', k, 'leads', n, 'vendidos', v, 'monto_usd', m) order by n desc), '[]')
        from (select coalesce(producto, 'Sin identificar') k, count(*) n, count(*) filter (where resultado = 'vendido') v,
                     coalesce(sum(monto_usd) filter (where resultado = 'vendido'), 0) m from _l group by 1 order by 2 desc limit 20) s),
    'porDia', (select coalesce(jsonb_agg(jsonb_build_object('fecha', to_char(g.dia, 'YYYY-MM-DD'), 'leads', coalesce(x.n, 0)) order by g.dia), '[]')
        from generate_series((d at time zone tz)::date, ((h at time zone tz)::date - 1), interval '1 day') g(dia)
        left join (select (created_at at time zone tz)::date dia, count(*) n from _l group by 1) x on x.dia = g.dia::date)
  ) into res;
  return res;
end $$;

-- El compilador JIT de Postgres tarda más de lo que ahorra en estas consultas cortas
alter function public.metricas(date, date) set jit = off;
alter function public.listar_leads(text, text, bigint, bigint, int) set jit = off;
alter function public.ver_lead(bigint) set jit = off;

-- ---------------------------------------------------------------------
-- Multimedia: depósito privado (lo usa la Edge Function con service_role)
-- ---------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('media', 'media', false) on conflict (id) do nothing;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
revoke all on function public.listar_leads(text, text, bigint, bigint, int), public.msg_json(public.mensajes),
  public.mensajes_anteriores(bigint, bigint, int) from public, anon, authenticated;
grant execute on function public.listar_leads(text, text, bigint, bigint, int), public.msg_json(public.mensajes),
  public.mensajes_anteriores(bigint, bigint, int) to service_role;
grant execute on function public.listar_leads(text, text, bigint, bigint, int), public.mensajes_anteriores(bigint, bigint, int) to authenticated;
