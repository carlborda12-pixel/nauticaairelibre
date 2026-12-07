-- =====================================================================
-- Asignación de clientes, privacidad del teléfono y guardado de chats
--  * Gerencia/administración asigna un vendedor fijo a cada cliente:
--    todas sus consultas le llegan directo. También asigna varias
--    consultas de una vez.
--  * Los vendedores no ven el número del cliente, solo el nombre con el
--    que figura en WhatsApp (se puede desactivar en Configuración).
--  * Cualquier usuario puede guardar la conversación completa que ve
--    (texto o PDF); queda registrado en el historial.
-- =====================================================================

alter table public.contactos add column if not exists vendedor_fijo uuid references public.perfiles(id) on delete set null;
create index if not exists contactos_vendedor_fijo_idx on public.contactos (vendedor_fijo) where vendedor_fijo is not null;

insert into public.ajustes(clave, valor) values ('ocultar_telefono', 'true') on conflict (clave) do nothing;

-- ¿Este usuario puede ver teléfonos?
create or replace function public.ve_telefono(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select rol = 'admin' from public.perfiles where id = p_user), false)
      or not coalesce((public.ajuste('ocultar_telefono') #>> '{}')::boolean, true)
$$;

-- En avisos y títulos, nunca el número: el nombre de WhatsApp o «Cliente nuevo»
create or replace function public.titulo_lead(p_lead bigint) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(c.nombre, 'Cliente nuevo') || coalesce(' · ' || p.nombre, '')
  from public.leads l join public.contactos c on c.id = l.contacto_id left join public.catalogo p on p.id = l.producto_id
  where l.id = p_lead
$$;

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
    'equipo_no_leidos', case when auth.uid() is null then 0 else public.equipo_no_leidos(l.id, auth.uid()) end)
  from public.contactos c
  left join public.catalogo p on p.id = l.producto_id
  left join public.perfiles u on u.id = l.asignado_a
  left join lateral (select cuerpo, tipo, direccion from public.mensajes x where x.lead_id = l.id and x.direccion <> 'nota'
                     order by x.created_at desc, x.id desc limit 1) m on true
  where c.id = l.contacto_id
$$;

create or replace function public.destino_inicial(c public.contactos) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  dias int := coalesce((public.ajuste('dias_titular') #>> '{}')::int, 30);
  z jsonb := public.ajuste('zonas');
  zona jsonb; pref text; u public.perfiles; nac text := public.telefono_nacional(c.wa_id);
begin
  if c.vendedor_fijo is not null then
    select * into u from public.perfiles where id = c.vendedor_fijo and activo;
    if u.id is not null then return jsonb_build_object('user', u.id, 'motivo', 'cliente asignado'); end if;
  end if;
  if c.titular_id is not null and c.ultima_actividad > now() - make_interval(days => dias) then
    select * into u from public.perfiles where id = c.titular_id and activo;
    if u.id is not null then return jsonb_build_object('user', u.id, 'motivo', 'titular'); end if;
  end if;
  if coalesce((z->>'activo')::boolean, false) then
    for zona in select * from jsonb_array_elements(coalesce(z->'lista', '[]')) loop
      for pref in select jsonb_array_elements_text(coalesce(zona->'prefijos', '[]')) loop
        if pref <> '' and nac like pref || '%' then
          select * into u from public.perfiles where activo and lower(nombre) = lower(zona->>'titular') limit 1;
          if u.id is not null then return jsonb_build_object('user', u.id, 'motivo', 'zona ' || (zona->>'nombre')); end if;
        end if;
      end loop;
    end loop;
  end if;
  return null;
end $$;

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
  execute consulta into filas, hay_mas using me.id, q, lim, antes, p_antes_id, public.ve_telefono(me.id);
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


-- Ficha de la consulta: vendedor fijo y teléfono solo para quien corresponde
alter function public.ver_lead(bigint) rename to ver_lead_completo;
create or replace function public.ver_lead(p_lead bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); r jsonb := public.ver_lead_completo(p_lead); c public.contactos;
begin
  select * into c from public.contactos where id = (select contacto_id from public.leads where id = p_lead);
  r := jsonb_set(r, '{contacto}', (r->'contacto') || jsonb_build_object(
         'id', c.id, 'vendedor_fijo', c.vendedor_fijo,
         'vendedor_fijo_nombre', (select nombre from public.perfiles where id = c.vendedor_fijo)));
  if not public.ve_telefono(me.id) then
    r := jsonb_set(r, '{contacto}', ((r->'contacto') - 'wa_id' - 'telefono' - 'telefono_fmt') || '{"telefono_oculto": true}');
  end if;
  return r;
end $$;
alter function public.ver_lead(bigint) set jit = off;

-- ---------------------------------------------------------------------
-- Asignación
-- ---------------------------------------------------------------------
-- Vendedor fijo de un cliente (null = sin vendedor fijo). Si tiene una consulta abierta, se le pasa también.
create or replace function public.asignar_cliente(p_contacto bigint, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); c public.contactos; dest public.perfiles; l public.leads; movida boolean := false;
begin
  if me.rol <> 'admin' then perform public.falla('Solo gerencia/administración.'); end if;
  select * into c from public.contactos where id = p_contacto;
  if c.id is null then perform public.falla('No existe ese cliente.'); end if;
  if p_user is not null then
    select * into dest from public.perfiles where id = p_user and activo;
    if dest.id is null then perform public.falla('Usuario inválido.'); end if;
  end if;
  update public.contactos set vendedor_fijo = dest.id, titular_id = coalesce(dest.id, titular_id),
    ultima_actividad = case when dest.id is not null then now() else ultima_actividad end
  where id = c.id;
  for l in select * from public.leads where contacto_id = c.id and estado <> 'cerrado' loop
    perform public.log_evento(l.id, 'cliente_asignado', me.id, coalesce('a ' || dest.nombre, 'sin vendedor fijo'));
    if dest.id is not null and l.asignado_a is distinct from dest.id then
      perform public.reasignar_lead(l.id, dest.id);
      movida := true;
    end if;
  end loop;
  return jsonb_build_object('vendedor_fijo', dest.id, 'vendedor_fijo_nombre', dest.nombre, 'consulta_reasignada', movida);
end $$;

-- Varias consultas a un vendedor, con un solo aviso
create or replace function public.asignar_leads(p_leads bigint[], p_user uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); dest public.perfiles; l public.leads; n int := 0;
begin
  if me.rol <> 'admin' then perform public.falla('Solo gerencia/administración.'); end if;
  if coalesce(cardinality(p_leads), 0) = 0 then perform public.falla('No elegiste consultas.'); end if;
  if cardinality(p_leads) > 200 then perform public.falla('Máximo 200 consultas por vez.'); end if;
  select * into dest from public.perfiles where id = p_user and activo;
  if dest.id is null then perform public.falla('Usuario inválido.'); end if;
  for l in select * from public.leads where id = any(p_leads) and estado <> 'cerrado' and asignado_a is distinct from dest.id for update loop
    update public.leads set estado = 'asignado', asignado_a = dest.id, asignado_at = now(), motivo_asignacion = 'reasignado',
      vence_at = case when primera_respuesta_at is null then public.vencimiento(now(), public.minutos_respuesta()) end
    where id = l.id;
    if l.primera_respuesta_at is not null then
      update public.contactos set titular_id = dest.id, ultima_actividad = now() where id = l.contacto_id;
    end if;
    perform public.log_evento(l.id, 'reasignado', me.id, 'a ' || dest.nombre);
    n := n + 1;
  end loop;
  if n > 0 and dest.id <> me.id then
    perform public.notificar(array[dest.id], '📌 ' || me.nombre || ' te asignó ' || n || case when n = 1 then ' consulta' else ' consultas' end,
      'Abrí el panel para verlas.', '/#bandeja', 'asignacion-' || dest.id);
  end if;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Privacidad (Configuración)
-- ---------------------------------------------------------------------
create or replace function public.guardar_privacidad(p_ocultar_telefono boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  insert into public.ajustes(clave, valor) values ('ocultar_telefono', to_jsonb(coalesce(p_ocultar_telefono, true)))
  on conflict (clave) do update set valor = excluded.valor;
end $$;

-- ---------------------------------------------------------------------
-- Guardar la conversación completa
-- ---------------------------------------------------------------------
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
    'mensajes', (select coalesce(jsonb_agg(jsonb_build_object('direccion', m.direccion, 'tipo', m.tipo, 'cuerpo', m.cuerpo,
                   'created_at', public.ms(m.created_at), 'autor', u.nombre) order by m.created_at, m.id), '[]')
                 from (select * from public.mensajes x where x.lead_id = l.id order by x.created_at, x.id limit 20000) m
                 left join public.perfiles u on u.id = m.user_id));
end $$;

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
revoke all on function public.ve_telefono(uuid), public.ver_lead_completo(bigint), public.ver_lead(bigint),
  public.asignar_cliente(bigint, uuid), public.asignar_leads(bigint[], uuid), public.guardar_privacidad(boolean),
  public.exportar_chat(bigint), public.listar_leads(text, text, bigint, bigint, int) from public, anon, authenticated;
grant execute on function public.ve_telefono(uuid), public.ver_lead_completo(bigint), public.ver_lead(bigint),
  public.asignar_cliente(bigint, uuid), public.asignar_leads(bigint[], uuid), public.guardar_privacidad(boolean),
  public.exportar_chat(bigint), public.listar_leads(text, text, bigint, bigint, int) to service_role;
grant execute on function public.ver_lead(bigint), public.asignar_cliente(bigint, uuid), public.asignar_leads(bigint[], uuid),
  public.guardar_privacidad(boolean), public.exportar_chat(bigint), public.listar_leads(text, text, bigint, bigint, int) to authenticated;
