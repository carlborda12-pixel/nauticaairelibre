-- =====================================================================
-- Provincia y canal de cada consulta
--  * Provincia y localidad: salen de la característica del teléfono
--    (datos de numeración de libphonenumber, Apache 2.0). Números del
--    exterior: se guarda el país.
--  * Canal: los anuncios de Instagram y Facebook se separan (lo hace la
--    Edge Function con el "referral" de Meta).
--  * Métricas por provincia y localidad; búsqueda por provincia.
-- =====================================================================

create table if not exists public.caracteristicas (
  prefijo text primary key,
  localidad text not null,
  provincia text not null
);
alter table public.caracteristicas enable row level security;
revoke all on public.caracteristicas from anon, authenticated;
grant all on public.caracteristicas to service_role;

-- Características telefónicas argentinas (prefijo nacional sin 0)
insert into public.caracteristicas(prefijo, localidad, provincia) values
  ('1', 'AMBA', 'CABA / GBA'),
  ('2202', 'González Catán/Virrey del Pino', 'Buenos Aires'),
  ('2204', 'Merlo', 'Buenos Aires'),
  ('2205', 'Merlo', 'Buenos Aires'),
  ('221', 'La Plata', 'Buenos Aires'),
  ('2221', 'Magdalena/Verónica', 'Buenos Aires'),
  ('2223', 'Brandsen', 'Buenos Aires'),
  ('2224', 'Glew/Guernica', 'Buenos Aires'),
  ('2225', 'Alejandro Korn', 'Buenos Aires'),
  ('2226', 'Cañuelas', 'Buenos Aires'),
  ('2227', 'Lobos', 'Buenos Aires'),
  ('2229', 'Juan María Gutiérrez/El Pato', 'Buenos Aires'),
  ('223', 'Mar del Plata', 'Buenos Aires'),
  ('2241', 'Chascomús', 'Buenos Aires'),
  ('2242', 'Lezama', 'Buenos Aires'),
  ('2243', 'General Belgrano', 'Buenos Aires'),
  ('2244', 'Las Flores', 'Buenos Aires'),
  ('2245', 'Dolores', 'Buenos Aires'),
  ('2246', 'Santa Teresita', 'Buenos Aires'),
  ('2252', 'San Clemente del Tuyú', 'Buenos Aires'),
  ('2254', 'Pinamar', 'Buenos Aires'),
  ('2255', 'Villa Gesell', 'Buenos Aires'),
  ('2257', 'Mar de Ajó', 'Buenos Aires'),
  ('2261', 'Lobería', 'Buenos Aires'),
  ('2262', 'Necochea', 'Buenos Aires'),
  ('2264', 'La Dulce (Nicanor Olivera)', 'Buenos Aires'),
  ('2265', 'Coronel Vidal', 'Buenos Aires'),
  ('2266', 'Balcarce', 'Buenos Aires'),
  ('2267', 'General Juan Madariaga', 'Buenos Aires'),
  ('2268', 'Maipú', 'Buenos Aires'),
  ('2271', 'San Miguel del Monte', 'Buenos Aires'),
  ('2272', 'Navarro', 'Buenos Aires'),
  ('2273', 'Carmen de Areco', 'Buenos Aires'),
  ('2274', 'Carlos Spegazzini', 'Buenos Aires'),
  ('2281', 'Azul', 'Buenos Aires'),
  ('2283', 'Tapalqué', 'Buenos Aires'),
  ('2284', 'Olavarría', 'Buenos Aires'),
  ('2285', 'Laprida', 'Buenos Aires'),
  ('2286', 'General La Madrid', 'Buenos Aires'),
  ('2291', 'Miramar', 'Buenos Aires'),
  ('2292', 'Benito Juárez', 'Buenos Aires'),
  ('2296', 'Ayacucho', 'Buenos Aires'),
  ('2297', 'Rauch', 'Buenos Aires'),
  ('2302', 'General Pico', 'La Pampa'),
  ('2304', 'Pilar', 'Buenos Aires'),
  ('2314', 'Bolívar', 'Buenos Aires'),
  ('2316', 'Daireaux', 'Buenos Aires'),
  ('2317', '9 de Julio', 'Buenos Aires'),
  ('2320', 'José C. Paz', 'Buenos Aires'),
  ('2323', 'Luján', 'Buenos Aires'),
  ('2324', 'Mercedes', 'Buenos Aires'),
  ('2325', 'San Andrés de Giles', 'Buenos Aires'),
  ('2326', 'San Antonio de Areco', 'Buenos Aires'),
  ('2331', 'Realicó', 'La Pampa'),
  ('2333', 'Quemú Quemú', 'La Pampa'),
  ('2334', 'Eduardo Castex', 'La Pampa'),
  ('2335', 'Dpto. Realicó/Rancul', 'La Pampa'),
  ('2336', 'Huinca Renancó/Villa Huidobro', 'Córdoba'),
  ('2337', 'América/Rivadavia', 'Buenos Aires'),
  ('2338', 'Victorica', 'La Pampa'),
  ('2342', 'Bragado', 'Buenos Aires'),
  ('2343', 'Norberto de La Riestra', 'Buenos Aires'),
  ('2344', 'Saladillo', 'Buenos Aires'),
  ('2345', '25 de Mayo', 'Buenos Aires'),
  ('2346', 'Chivilcoy', 'Buenos Aires'),
  ('2352', 'Chacabuco', 'Buenos Aires'),
  ('2353', 'General Arenales', 'Buenos Aires'),
  ('2354', 'Vedia', 'Buenos Aires'),
  ('2355', 'Lincoln', 'Buenos Aires'),
  ('2356', 'General Pinto', 'Buenos Aires'),
  ('2357', 'Carlos Tejedor', 'Buenos Aires'),
  ('2358', 'Los Toldos', 'Buenos Aires'),
  ('236', 'Junín', 'Buenos Aires'),
  ('237', 'Moreno', 'Buenos Aires'),
  ('2392', 'Trenque Lauquen', 'Buenos Aires'),
  ('2393', 'Salazar', 'Buenos Aires'),
  ('2394', 'Tres Lomas/Salliqueló', 'Buenos Aires'),
  ('2395', 'Carlos Casares', 'Buenos Aires'),
  ('2396', 'Pehuajó', 'Buenos Aires'),
  ('2473', 'Colón', 'Buenos Aires'),
  ('2474', 'Salto', 'Buenos Aires'),
  ('2475', 'Rojas', 'Buenos Aires'),
  ('2477', 'Pergamino', 'Buenos Aires'),
  ('2478', 'Arrecifes', 'Buenos Aires'),
  ('249', 'Tandil', 'Buenos Aires'),
  ('260', 'San Rafael', 'Mendoza'),
  ('261', 'Mendoza', 'Mendoza'),
  ('2622', 'Tunuyán', 'Mendoza'),
  ('2624', 'Uspallata', 'Mendoza'),
  ('2625', 'General Alvear', 'Mendoza'),
  ('2626', 'La Paz', 'Mendoza'),
  ('263', 'San Martín', 'Mendoza'),
  ('2643', 'San Juan', 'San Juan'),
  ('2644', 'San Juan', 'San Juan'),
  ('2645', 'San Juan', 'San Juan'),
  ('2646', 'Villa San Agustín', 'San Juan'),
  ('2647', 'San José de Jáchal', 'San Juan'),
  ('2648', 'Calingasta', 'San Juan'),
  ('2651', 'San Francisco del Monte de Oro', 'San Luis'),
  ('2655', 'La Toma', 'San Luis'),
  ('2656', 'Merlo', 'San Luis'),
  ('2657', 'Villa Mercedes', 'San Luis'),
  ('2658', 'Buena Esperanza', 'San Luis'),
  ('266', 'San Luis', 'San Luis'),
  ('28', 'Trelew/Rawson', 'Chubut'),
  ('2901', 'Ushuaia', 'Tierra del Fuego'),
  ('2902', 'Río Turbio', 'Santa Cruz'),
  ('2903', 'Río Mayo', 'Chubut'),
  ('291', 'Bahía Blanca', 'Buenos Aires'),
  ('2920', 'Viedma', 'Río Negro'),
  ('2921', 'Coronel Dorrego', 'Buenos Aires'),
  ('2922', 'Coronel Pringles', 'Buenos Aires'),
  ('2923', 'Pigüé', 'Buenos Aires'),
  ('2924', 'Darregueira', 'Buenos Aires'),
  ('2925', 'Villa Iris', 'Buenos Aires'),
  ('2926', 'Coronel Suárez', 'Buenos Aires'),
  ('2927', 'Médanos', 'Buenos Aires'),
  ('2928', 'Pedro Luro', 'Buenos Aires'),
  ('2929', 'Guaminí', 'Buenos Aires'),
  ('2931', 'Río Colorado', 'Río Negro'),
  ('2932', 'Punta Alta', 'Buenos Aires'),
  ('2933', 'Huanguelén', 'Buenos Aires'),
  ('2934', 'San Antonio Oeste', 'Río Negro'),
  ('2935', 'Rivera', 'Buenos Aires'),
  ('2936', 'Carhué', 'Buenos Aires'),
  ('2940', 'Ingeniero Jacobacci', 'Río Negro'),
  ('2942', 'Zapala', 'Neuquén'),
  ('2944', 'San Carlos de Bariloche', 'Río Negro'),
  ('2945', 'Esquel', 'Chubut'),
  ('2946', 'Choele Choel', 'Río Negro'),
  ('2948', 'Chos Malal', 'Neuquén'),
  ('2952', 'General Acha', 'La Pampa'),
  ('2953', 'Macachín', 'La Pampa'),
  ('2954', 'Santa Rosa', 'La Pampa'),
  ('2962', 'Puerto San Julián', 'Santa Cruz'),
  ('2963', 'Perito Moreno', 'Santa Cruz'),
  ('2964', 'Río Grande', 'Tierra del Fuego'),
  ('2966', 'Río Gallegos', 'Santa Cruz'),
  ('2972', 'San Martín de los Andes', 'Neuquén'),
  ('2974', 'Comodoro Rivadavia', 'Chubut'),
  ('2975', 'Comodoro Rivadavia', 'Chubut'),
  ('2976', 'Comodoro Rivadavia', 'Chubut'),
  ('29824', 'Claromecó', 'Buenos Aires'),
  ('298240', 'Orense', 'Buenos Aires'),
  ('298242', 'Orense', 'Buenos Aires'),
  ('2982497', 'San Francisco de Bellocq', 'Buenos Aires'),
  ('2983', 'Tres Arroyos', 'Buenos Aires'),
  ('2984', 'General Roca', 'Río Negro'),
  ('2985', 'General Roca', 'Río Negro'),
  ('299', 'Neuquén', 'Neuquén'),
  ('3327', 'Benavídez', 'Buenos Aires'),
  ('3329', 'San Pedro', 'Buenos Aires'),
  ('336', 'San Nicolás', 'Buenos Aires'),
  ('3382', 'Rufino', 'Santa Fe'),
  ('3385', 'Laboulaye', 'Córdoba'),
  ('3387', 'Buchardo', 'Córdoba'),
  ('3388', 'General Villegas', 'Buenos Aires'),
  ('3400', 'Villa Constitución', 'Santa Fe'),
  ('3401', 'El Trébol', 'Santa Fe'),
  ('3402', 'Arroyo Seco', 'Santa Fe'),
  ('3404', 'Dpto. Las Colonias', 'Santa Fe'),
  ('3405', 'San Javier', 'Santa Fe'),
  ('3406', 'San Jorge', 'Santa Fe'),
  ('3407', 'Ramallo', 'Buenos Aires'),
  ('3408', 'San Cristóbal', 'Santa Fe'),
  ('3409', 'Moisés Ville', 'Santa Fe'),
  ('341', 'Rosario', 'Santa Fe'),
  ('342', 'Santa Fe', 'Santa Fe'),
  ('3433', 'Paraná', 'Entre Ríos'),
  ('3434', 'Paraná', 'Entre Ríos'),
  ('3435', 'Nogoyá', 'Entre Ríos'),
  ('3436', 'Victoria', 'Entre Ríos'),
  ('3437', 'La Paz', 'Entre Ríos'),
  ('3438', 'Bovril', 'Entre Ríos'),
  ('3442', 'Concepción del Uruguay', 'Entre Ríos'),
  ('3444', 'Gualeguay', 'Entre Ríos'),
  ('3445', 'Rosario del Tala', 'Entre Ríos'),
  ('3446', 'Gualeguaychú', 'Entre Ríos'),
  ('3447', 'Colón', 'Entre Ríos'),
  ('3454', 'Federal', 'Entre Ríos'),
  ('3455', 'Villaguay', 'Entre Ríos'),
  ('3456', 'Chajarí', 'Entre Ríos'),
  ('3458', 'San José de Feliciano', 'Entre Ríos'),
  ('3460', 'Santa Teresa', 'Santa Fe'),
  ('3462', 'Venado Tuerto', 'Santa Fe'),
  ('3463', 'Canals', 'Córdoba'),
  ('3464', 'Casilda', 'Santa Fe'),
  ('3465', 'Firmat', 'Santa Fe'),
  ('3466', 'Barrancas', 'Santa Fe'),
  ('3467', 'Cruz Alta, Córdoba/San José de la Esquina', 'Santa Fe'),
  ('3468', 'Corral de Bustos', 'Córdoba'),
  ('3469', 'Acebal', 'Santa Fe'),
  ('3471', 'Cañada de Gómez', 'Santa Fe'),
  ('3472', 'Marcos Juárez', 'Córdoba'),
  ('3476', 'San Lorenzo', 'Santa Fe'),
  ('3482', 'Reconquista', 'Santa Fe'),
  ('3483', 'Vera', 'Santa Fe'),
  ('3484', 'Escobar', 'Buenos Aires'),
  ('3487', 'Zárate', 'Buenos Aires'),
  ('3489', 'Campana', 'Buenos Aires'),
  ('3491', 'Ceres', 'Santa Fe'),
  ('3492', 'Rafaela', 'Santa Fe'),
  ('3493', 'Sunchales', 'Santa Fe'),
  ('3496', 'Esperanza', 'Santa Fe'),
  ('3497', 'Llambi Campbell', 'Santa Fe'),
  ('3498', 'San Justo', 'Santa Fe'),
  ('351', 'Córdoba', 'Córdoba'),
  ('3521', 'Deán Funes', 'Córdoba'),
  ('3522', 'Villa de María', 'Córdoba'),
  ('3524', 'Villa del Totoral', 'Córdoba'),
  ('3525', 'Jesús María', 'Córdoba'),
  ('3532', 'Oliva', 'Córdoba'),
  ('3533', 'Las Varillas', 'Córdoba'),
  ('3534', 'Villa María', 'Córdoba'),
  ('3535', 'Villa María', 'Córdoba'),
  ('3536', 'Villa María', 'Córdoba'),
  ('3537', 'Bell Ville', 'Córdoba'),
  ('35412', 'Villa Carlos Paz', 'Córdoba'),
  ('35413', 'Villa Carlos Paz', 'Córdoba'),
  ('35414', 'Villa Carlos Paz', 'Córdoba'),
  ('35415', 'Villa Carlos Paz', 'Córdoba'),
  ('35416', 'Villa Carlos Paz', 'Córdoba'),
  ('35417', 'Cosquín', 'Córdoba'),
  ('3542', 'Salsacate', 'Córdoba'),
  ('3543', 'Córdoba (Argüello)', 'Córdoba'),
  ('3544', 'Villa Dolores', 'Córdoba'),
  ('3546', 'Santa Rosa de Calamuchita', 'Córdoba'),
  ('3547', 'Alta Gracia', 'Córdoba'),
  ('3548', 'La Falda', 'Córdoba'),
  ('3549', 'Cruz del Eje', 'Córdoba'),
  ('3562', 'Morteros', 'Córdoba'),
  ('3563', 'Balnearia', 'Córdoba'),
  ('3564', 'San Francisco', 'Córdoba'),
  ('3571', 'Río Tercero', 'Córdoba'),
  ('3572', 'Río Segundo', 'Córdoba'),
  ('3573', 'Villa del Rosario', 'Córdoba'),
  ('3574', 'Río Primero', 'Córdoba'),
  ('3575', 'La Puerta', 'Córdoba'),
  ('3576', 'Arroyito', 'Córdoba'),
  ('3582', 'Sampacho', 'Córdoba'),
  ('3583', 'Vicuña Mackenna', 'Córdoba'),
  ('3584', 'La Carlota', 'Córdoba'),
  ('3585', 'Adelia María', 'Córdoba'),
  ('3586', 'Río Cuarto', 'Córdoba'),
  ('362', 'Resistencia', 'Chaco'),
  ('364', 'Presidencia Roque Sáenz Peña', 'Chaco'),
  ('370', 'Formosa', 'Formosa'),
  ('3711', 'Ingeniero Juárez', 'Formosa'),
  ('3715', 'Las Lomitas', 'Formosa'),
  ('3716', 'Comandante Fontana', 'Formosa'),
  ('3718', 'Clorinda', 'Formosa'),
  ('3721', 'Charadai', 'Chaco'),
  ('3725', 'General José de San Martín', 'Chaco'),
  ('3731', 'Charata', 'Chaco'),
  ('3734', 'Machagai/Presidencia de la Plaza', 'Chaco'),
  ('3735', 'Villa Ángela', 'Chaco'),
  ('3741', 'Bernardo de Irigoyen', 'Misiones'),
  ('3743', 'Puerto Rico', 'Misiones'),
  ('3751', 'Eldorado', 'Misiones'),
  ('3754', 'Leandro N. Alem', 'Misiones'),
  ('3755', 'Oberá', 'Misiones'),
  ('3756', 'Santo Tomé', 'Corrientes'),
  ('3757', 'Puerto Iguazú', 'Misiones'),
  ('3758', 'Apóstoles', 'Misiones'),
  ('376', 'Posadas', 'Misiones'),
  ('3772', 'Paso de los Libres', 'Corrientes'),
  ('3773', 'Mercedes', 'Corrientes'),
  ('3774', 'Curuzú Cuatiá', 'Corrientes'),
  ('3775', 'Monte Caseros', 'Corrientes'),
  ('3777', 'Goya', 'Corrientes'),
  ('3781', 'Caá Catí', 'Corrientes'),
  ('3782', 'Saladas', 'Corrientes'),
  ('3786', 'Ituzaingó', 'Corrientes'),
  ('379', 'Corrientes', 'Corrientes'),
  ('380', 'La Rioja', 'La Rioja'),
  ('381', 'San Miguel de Tucumán', 'Tucumán'),
  ('3821', 'Chepes', 'La Rioja'),
  ('3825', 'Chilecito', 'La Rioja'),
  ('3826', 'Chamical', 'La Rioja'),
  ('3827', 'Aimogasta', 'La Rioja'),
  ('3832', 'Recreo', 'Catamarca'),
  ('3834', 'San Fernando del Valle de Catamarca', 'Catamarca'),
  ('3835', 'Andalgalá', 'Catamarca'),
  ('3836', 'Andalgalá', 'Catamarca'),
  ('3837', 'Tinogasta', 'Catamarca'),
  ('3838', 'Santa María', 'Catamarca'),
  ('3841', 'Monte Quemado', 'Santiago del Estero'),
  ('3843', 'Quimilí', 'Santiago del Estero'),
  ('3844', 'Añatuya', 'Santiago del Estero'),
  ('3845', 'Loreto', 'Santiago del Estero'),
  ('3846', 'Tintina', 'Santiago del Estero'),
  ('3853', 'Santiago del Estero', 'Santiago del Estero'),
  ('3854', 'Frías', 'Santiago del Estero'),
  ('3855', 'Suncho Corral', 'Santiago del Estero'),
  ('3856', 'Villa Ojo de Agua', 'Santiago del Estero'),
  ('3857', 'Bandera', 'Santiago del Estero'),
  ('3858', 'Termas de Río Hondo', 'Santiago del Estero'),
  ('3861', 'Nueva Esperanza', 'Santiago del Estero'),
  ('3862', 'Trancas', 'Tucumán'),
  ('3863', 'Monteros', 'Tucumán'),
  ('3865', 'Concepción', 'Tucumán'),
  ('3867', 'Tafí del Valle', 'Tucumán'),
  ('3868', 'Cafayate', 'Salta'),
  ('3869', 'Ranchillos y San Miguel', 'Tucumán'),
  ('3872', 'Salta', 'Salta'),
  ('3873', 'Tartagal', 'Salta'),
  ('3874', 'Salta', 'Salta'),
  ('3875', 'Salta', 'Salta'),
  ('3876', 'San José de Metán', 'Salta'),
  ('3877', 'Joaquín Víctor González', 'Salta'),
  ('3878', 'Orán', 'Salta'),
  ('3883', 'San Salvador de Jujuy', 'Jujuy'),
  ('3884', 'San Salvador de Jujuy', 'Jujuy'),
  ('3885', 'La Quiaca', 'Jujuy'),
  ('3886', 'Libertador General San Martín', 'Jujuy'),
  ('3887', 'Humahuaca', 'Jujuy'),
  ('38883', 'San Pedro de Jujuy', 'Jujuy'),
  ('38884', 'San Pedro de Jujuy', 'Jujuy'),
  ('38885', 'San Pedro de Jujuy', 'Jujuy'),
  ('38886', 'San Pedro de Jujuy', 'Jujuy'),
  ('3891', 'Graneros', 'Tucumán'),
  ('3892', 'Amaicha del Valle', 'Tucumán'),
  ('3894', 'Burruyacú', 'Tucumán')
on conflict (prefijo) do update set localidad = excluded.localidad, provincia = excluded.provincia;


-- ---------------------------------------------------------------------
-- Ubicación a partir del número de WhatsApp
-- ---------------------------------------------------------------------
create or replace function public.ubicacion_telefono(p_wa text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d text := regexp_replace(coalesce(p_wa, ''), '\D', '', 'g'); nac text; r public.caracteristicas;
begin
  if d = '' then return null; end if;
  if d not like '54%' then
    return jsonb_build_object('localidad', null, 'provincia', case
      when d like '595%' then 'Paraguay' when d like '598%' then 'Uruguay' when d like '591%' then 'Bolivia'
      when d like '55%' then 'Brasil' when d like '56%' then 'Chile' when d like '34%' then 'España'
      when d like '1%' then 'EE.UU. / Canadá' else 'Exterior' end);
  end if;
  nac := public.telefono_nacional(d);
  select * into r from public.caracteristicas where nac like prefijo || '%' order by length(prefijo) desc limit 1;
  if r.prefijo is null then return null; end if;
  return jsonb_build_object('localidad', r.localidad, 'provincia', r.provincia);
end $$;

-- Completa provincia/localidad al crear un contacto (sin pisar lo que ya tenga)
create or replace function public.contactos_ubicacion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare u jsonb;
begin
  if new.provincia is null or new.localidad is null then
    u := public.ubicacion_telefono(new.wa_id);
    if u is not null then
      new.provincia := coalesce(new.provincia, u->>'provincia');
      new.localidad := coalesce(new.localidad, u->>'localidad');
    end if;
  end if;
  return new;
end $$;

drop trigger if exists contactos_ubicacion on public.contactos;
create trigger contactos_ubicacion before insert on public.contactos
  for each row execute function public.contactos_ubicacion();

-- Contactos que ya existían
update public.contactos c set
  provincia = coalesce(c.provincia, u->>'provincia'),
  localidad = coalesce(c.localidad, u->>'localidad')
from (select id, public.ubicacion_telefono(wa_id) u from public.contactos where provincia is null or localidad is null) x
where x.id = c.id and x.u is not null;

-- ---------------------------------------------------------------------
-- Orígenes: anuncios separados por red
-- ---------------------------------------------------------------------
create or replace function public.origenes_todos() returns jsonb
language sql immutable as $$
  select (select jsonb_agg(o->>'nombre') from jsonb_array_elements(public.origenes()) o)
         || '["Anuncio Instagram","Anuncio Facebook","Anuncio Meta","Publicación Meta","Directo (sin link)","Otro"]'::jsonb
$$;

-- ---------------------------------------------------------------------
-- Fila de la bandeja: ahora con provincia y localidad
-- ---------------------------------------------------------------------
create or replace function public.fila_lead(l public.leads) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'estado', l.estado, 'etapa', l.etapa, 'resultado', l.resultado, 'monto_usd', l.monto_usd,
    'origen', l.origen, 'motivo_asignacion', l.motivo_asignacion, 'asignado_a', l.asignado_a,
    'vence_at', public.ms(l.vence_at), 'created_at', public.ms(l.created_at), 'ultimo_in_at', public.ms(l.ultimo_in_at),
    'ultimo_out_at', public.ms(l.ultimo_out_at), 'no_leidos', l.no_leidos, 'primera_respuesta_at', public.ms(l.primera_respuesta_at),
    'nombre', c.nombre, 'wa_id', c.wa_id, 'telefono', c.telefono, 'provincia', c.provincia, 'localidad', c.localidad,
    'producto', p.nombre, 'producto_codigo', p.codigo, 'producto_id', l.producto_id, 'asignado_nombre', u.nombre,
    'ultimo_texto', m.cuerpo, 'ultimo_tipo', m.tipo, 'ultimo_dir', m.direccion)
  from public.contactos c
  left join public.catalogo p on p.id = l.producto_id
  left join public.perfiles u on u.id = l.asignado_a
  left join lateral (select cuerpo, tipo, direccion from public.mensajes x where x.lead_id = l.id and x.direccion <> 'nota'
                     order by x.created_at desc, x.id desc limit 1) m on true
  where c.id = l.contacto_id
$$;

-- Búsqueda: también por provincia o localidad
create or replace function public.listar_leads(p_vista text default 'pool', p_q text default '') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me public.perfiles := public.yo(); q text := nullif(btrim(coalesce(p_q, '')), ''); filas jsonb;
begin
  if p_vista not in ('pool', 'mios', 'todos', 'cerrados') then perform public.falla('Vista inválida.'); end if;
  if p_vista = 'todos' and me.rol <> 'admin' then perform public.falla('Solo gerencia.'); end if;
  select coalesce(jsonb_agg(public.fila_lead(x) order by
           case when p_vista = 'cerrados' then x.cerrado_at else coalesce(x.ultimo_in_at, x.created_at) end desc), '[]')
  into filas
  from (
    select l.* from public.leads l
    join public.contactos c on c.id = l.contacto_id
    left join public.catalogo p on p.id = l.producto_id
    where case p_vista
            when 'pool' then l.estado = 'pendiente'
            when 'mios' then l.estado = 'asignado' and l.asignado_a = me.id
            when 'todos' then l.estado <> 'cerrado'
            else l.estado = 'cerrado' and (me.rol = 'admin' or l.asignado_a = me.id) end
      and (q is null or c.nombre ilike '%' || q || '%' or c.telefono like '%' || q || '%' or p.nombre ilike '%' || q || '%'
           or c.provincia ilike '%' || q || '%' or c.localidad ilike '%' || q || '%')
    order by case when p_vista = 'cerrados' then l.cerrado_at else coalesce(l.ultimo_in_at, l.created_at) end desc
    limit 300
  ) x;
  return jsonb_build_object(
    'leads', filas,
    'counts', jsonb_build_object(
      'pool', (select count(*) from public.leads where estado = 'pendiente'),
      'mios', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id),
      'mios_no_leidos', (select count(*) from public.leads where estado = 'asignado' and asignado_a = me.id and no_leidos > 0),
      'todos', case when me.rol = 'admin' then (select count(*) from public.leads where estado <> 'cerrado') end),
    'ahora', public.ms(now()));
end $$;

-- Métricas: se agregan porProvincia y porLocalidad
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
    'porVendedor', (select coalesce(jsonb_agg(v order by v->>'nombre'), '[]') from (
        select jsonb_build_object('id', u.id, 'nombre', u.nombre, 'rol', u.rol,
          'leads', (select count(*) from _l where asignado_a = u.id),
          'tomados', (select count(*) from _e where tipo = 'tomado' and user_id = u.id),
          'respondidos', (select count(*) from _l where primera_respuesta_por = u.id),
          'respuesta_mediana_min', (select round((percentile_cont(0.5) within group (order by
              extract(epoch from (primera_respuesta_at - case when asignado_at is not null and asignado_at <= primera_respuesta_at then asignado_at else created_at end)) / 60))::numeric, 1)
              from _l where primera_respuesta_por = u.id),
          'timeouts', (select count(*) from _e where tipo = 'liberado_timeout' and user_id = u.id),
          'abiertos', (select count(*) from _l where asignado_a = u.id and estado = 'asignado'),
          'vendidos', (select count(*) from _l where asignado_a = u.id and resultado = 'vendido'),
          'monto_usd', (select coalesce(sum(monto_usd), 0) from _l where asignado_a = u.id and resultado = 'vendido'),
          'conversion', (select case when count(*) > 0 then (count(*) filter (where resultado = 'vendido'))::numeric / count(*) else 0 end
                         from _l where asignado_a = u.id)) v
        from public.perfiles u
        where u.rol = 'vendedor' and u.activo or exists (select 1 from _l where asignado_a = u.id or primera_respuesta_por = u.id)) s),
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
    'porDia', (select coalesce(jsonb_agg(jsonb_build_object('fecha', to_char(dia, 'YYYY-MM-DD'), 'leads',
                 (select count(*) from _l where (created_at at time zone tz)::date = dia)) order by dia), '[]')
        from generate_series((d at time zone tz)::date, ((h at time zone tz)::date - 1), interval '1 day') g(dia))
  ) into res;
  return res;
end $$;


-- ---------------------------------------------------------------------
-- Permisos de lo nuevo (Supabase da execute a todos por defecto)
-- ---------------------------------------------------------------------
revoke all on function public.ubicacion_telefono(text) from public, anon, authenticated;
revoke all on function public.contactos_ubicacion() from public, anon, authenticated;
grant execute on function public.ubicacion_telefono(text), public.contactos_ubicacion() to service_role;
