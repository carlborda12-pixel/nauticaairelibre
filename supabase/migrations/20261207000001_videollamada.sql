-- =====================================================================
-- Videollamadas por link
-- Cada usuario guarda su link fijo de videollamada (Google Meet, Zoom, Jitsi…).
-- Desde el chat, "Invitar a videollamada" arma el mensaje con ese link y el
-- vendedor lo envía como una respuesta común: no necesita el número del cliente.
-- =====================================================================

alter table public.perfiles add column if not exists link_video text;

-- Normaliza y valida el link: vacío = sin link; si no, https y sin espacios.
create or replace function public.link_video_valido(p_link text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare v text := btrim(coalesce(p_link, ''));
begin
  if v = '' then return null; end if;
  if v !~* '^[a-z][a-z0-9+.-]*:' then v := 'https://' || v; end if;   -- "meet.google.com/…" sin https
  if length(v) > 300 or v !~* '^https://[^[:space:]<>"''`]{4,}$' then
    perform public.falla('El link tiene que empezar con https:// y no puede tener espacios (máximo 300 caracteres).');
  end if;
  return v;
end $$;

-- Cada uno guarda el suyo; gerencia puede guardar el de cualquiera.
create or replace function public.guardar_link_video(p_link text, p_user uuid default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); destino uuid; v text;
begin
  destino := coalesce(p_user, me.id);
  if destino <> me.id and me.rol <> 'admin' then perform public.falla('Solo gerencia puede cambiar el link de otro usuario.'); end if;
  if not exists (select 1 from public.perfiles where id = destino) then perform public.falla('No existe.'); end if;
  v := public.link_video_valido(p_link);
  update public.perfiles set link_video = v where id = destino;
  return v;
end $$;

-- mi_config: suma el link propio
alter function public.mi_config() rename to mi_config_lineas;
create or replace function public.mi_config() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); r jsonb := public.mi_config_lineas();
begin
  return jsonb_set(r, '{user,link_video}', coalesce(to_jsonb(me.link_video), 'null'::jsonb));
end $$;

-- Lista de usuarios de gerencia: suma el link de cada uno
create or replace function public.admin_usuarios() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.es_admin() then perform public.falla('Solo gerencia/administración.'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'usuario', usuario, 'rol', rol,
            'recibe_leads', recibe_leads, 'activo', activo, 'link_video', link_video) order by activo desc, rol desc, nombre), '[]') from public.perfiles);
end $$;

-- Permisos
revoke all on function public.link_video_valido(text), public.guardar_link_video(text, uuid), public.mi_config_lineas(), public.mi_config()
  from public, anon, authenticated;
grant execute on function public.link_video_valido(text), public.guardar_link_video(text, uuid), public.mi_config_lineas(), public.mi_config() to service_role;
grant execute on function public.guardar_link_video(text, uuid), public.mi_config() to authenticated;
