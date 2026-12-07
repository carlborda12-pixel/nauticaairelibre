-- Envío de audios, fotos, videos y documentos desde el panel.
-- registrar_salida ahora guarda también el id del archivo (para verlo/escucharlo en el chat).

drop function if exists public.registrar_salida(bigint, uuid, text, text, text, text);

create or replace function public.registrar_salida(p_lead bigint, p_user uuid, p_texto text, p_wa_msg_id text, p_estado text,
  p_tipo text default 'text', p_media text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.leads; primera boolean;
begin
  select * into l from public.leads where id = p_lead for update;
  primera := l.primera_respuesta_at is null;
  insert into public.mensajes(lead_id, direccion, user_id, tipo, cuerpo, media_id, wa_msg_id, estado)
  values (p_lead, 'out', p_user, p_tipo, nullif(p_texto, ''), p_media, p_wa_msg_id, p_estado);
  if p_tipo = 'auto' then return; end if;  -- la bienvenida automática no cuenta como respuesta
  update public.leads set ultimo_out_at = now(), no_leidos = 0,
    primera_respuesta_at = coalesce(primera_respuesta_at, now()),
    primera_respuesta_por = coalesce(primera_respuesta_por, p_user),
    vence_at = null
  where id = p_lead returning * into l;
  if primera then
    perform public.log_evento(p_lead, 'primera_respuesta', p_user,
      round(extract(epoch from (now() - coalesce(l.asignado_at, l.created_at))) / 60)::text);
  end if;
  if l.asignado_a is not null then
    update public.contactos set titular_id = l.asignado_a, ultima_actividad = now() where id = l.contacto_id;
  end if;
end $$;

revoke all on function public.registrar_salida(bigint, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.registrar_salida(bigint, uuid, text, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
