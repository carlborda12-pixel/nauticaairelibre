-- =====================================================================
-- Chat del equipo: conversación interna por consulta entre gerencia /
-- administración y el vendedor, al lado del chat con el cliente.
-- El cliente nunca la ve. Gerencia puede marcar un mensaje como
-- "sugerencia de respuesta" para que el vendedor la use con un toque.
-- =====================================================================

create table if not exists public.chat_equipo (
  id bigserial primary key,
  lead_id bigint not null references public.leads(id) on delete cascade,
  user_id uuid not null references public.perfiles(id),
  cuerpo text not null check (char_length(cuerpo) between 1 and 2000),
  sugerencia boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists chat_equipo_lead_idx on public.chat_equipo(lead_id, created_at);

create table if not exists public.chat_equipo_visto (
  lead_id bigint not null references public.leads(id) on delete cascade,
  user_id uuid not null references public.perfiles(id) on delete cascade,
  visto_at timestamptz not null default now(),
  primary key (lead_id, user_id)
);

alter table public.chat_equipo enable row level security;
alter table public.chat_equipo_visto enable row level security;
revoke all on public.chat_equipo, public.chat_equipo_visto from anon, authenticated;
grant all on public.chat_equipo, public.chat_equipo_visto to service_role;
grant all on sequence public.chat_equipo_id_seq to service_role;
-- Lectura directa solo para que Realtime avise, con las mismas reglas que el chat del cliente
grant select on public.chat_equipo to authenticated;
drop policy if exists chat_equipo_ver on public.chat_equipo;
create policy chat_equipo_ver on public.chat_equipo for select to authenticated
  using (exists (select 1 from public.leads l where l.id = chat_equipo.lead_id and public.puede_ver(auth.uid(), l)));

-- ---------------------------------------------------------------------
-- Funciones
-- ---------------------------------------------------------------------
create or replace function public.equipo_fila(m public.chat_equipo, p_me uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.id, 'cuerpo', m.cuerpo, 'sugerencia', m.sugerencia, 'created_at', public.ms(m.created_at),
                            'autor', u.nombre, 'autor_rol', u.rol, 'mio', m.user_id = p_me)
  from public.perfiles u where u.id = m.user_id
$$;

create or replace function public.listar_equipo(p_lead bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); l public.leads;
begin
  l := public.exigir_ver(me.id, p_lead);
  insert into public.chat_equipo_visto(lead_id, user_id, visto_at) values (l.id, me.id, now())
  on conflict (lead_id, user_id) do update set visto_at = excluded.visto_at;
  return (select coalesce(jsonb_agg(public.equipo_fila(m, me.id) order by m.created_at, m.id), '[]')
          from public.chat_equipo m where m.lead_id = l.id);
end $$;

create or replace function public.enviar_equipo(p_lead bigint, p_texto text, p_sugerencia boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me public.perfiles := public.yo(); l public.leads; t text := btrim(coalesce(p_texto, ''));
  sug boolean := coalesce(p_sugerencia, false) and me.rol = 'admin';
  m public.chat_equipo; dest uuid[];
begin
  if t = '' then perform public.falla('El mensaje está vacío.'); end if;
  if char_length(t) > 2000 then perform public.falla('El mensaje es demasiado largo (máximo 2000 caracteres).'); end if;
  l := public.exigir_ver(me.id, p_lead);
  insert into public.chat_equipo(lead_id, user_id, cuerpo, sugerencia) values (l.id, me.id, t, sug) returning * into m;
  insert into public.chat_equipo_visto(lead_id, user_id, visto_at) values (l.id, me.id, now())
  on conflict (lead_id, user_id) do update set visto_at = excluded.visto_at;
  -- Aviso al celular: gerencia -> vendedor asignado; vendedor -> gerencia y administración
  if me.rol = 'admin' then
    dest := case when l.asignado_a is not null and l.asignado_a <> me.id then array[l.asignado_a] end;
  else
    select array_agg(id) into dest from public.perfiles where rol = 'admin' and activo and id <> me.id;
  end if;
  perform public.notificar(dest,
    (case when sug then '💡 Sugerencia de ' else '💬 ' end) || me.nombre || ' · ' || public.titulo_lead(l.id),
    left(t, 160), '/#lead/' || l.id || '/equipo', 'equipo-' || l.id);
  return public.equipo_fila(m, me.id);
end $$;

-- Mensajes del equipo sin leer, para el usuario que pide la lista
create or replace function public.equipo_no_leidos(p_lead bigint, p_user uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.chat_equipo m
  where m.lead_id = p_lead and m.user_id <> p_user
    and m.created_at > coalesce((select v.visto_at from public.chat_equipo_visto v where v.lead_id = p_lead and v.user_id = p_user), '-infinity')
$$;

-- Fila de la bandeja: se agrega equipo_no_leidos (resto igual que la migración anterior)
create or replace function public.fila_lead(l public.leads) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'estado', l.estado, 'etapa', l.etapa, 'resultado', l.resultado, 'monto_usd', l.monto_usd,
    'origen', l.origen, 'motivo_asignacion', l.motivo_asignacion, 'asignado_a', l.asignado_a,
    'vence_at', public.ms(l.vence_at), 'created_at', public.ms(l.created_at), 'ultimo_in_at', public.ms(l.ultimo_in_at),
    'ultimo_out_at', public.ms(l.ultimo_out_at), 'no_leidos', l.no_leidos, 'primera_respuesta_at', public.ms(l.primera_respuesta_at),
    'nombre', c.nombre, 'wa_id', c.wa_id, 'telefono', c.telefono, 'provincia', c.provincia, 'localidad', c.localidad,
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

-- ---------------------------------------------------------------------
-- Permisos y tiempo real
-- ---------------------------------------------------------------------
revoke all on function public.equipo_fila(public.chat_equipo, uuid), public.listar_equipo(bigint),
  public.enviar_equipo(bigint, text, boolean), public.equipo_no_leidos(bigint, uuid) from public, anon, authenticated;
grant execute on function public.equipo_fila(public.chat_equipo, uuid), public.listar_equipo(bigint),
  public.enviar_equipo(bigint, text, boolean), public.equipo_no_leidos(bigint, uuid) to service_role;
grant execute on function public.listar_equipo(bigint), public.enviar_equipo(bigint, text, boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin execute 'alter publication supabase_realtime add table public.chat_equipo'; exception when duplicate_object then null; end;
  end if;
end $$;
