// Envío de mensajes desde el panel. Valida la sesión, aplica las reglas en SQL y envía por la API de Meta.
import { admin, usuario, rpc, ErrorNegocio } from '../_shared/supabase.ts';
import { cors, json, error } from '../_shared/cors.ts';
import { wa, enviarTexto, enviarPlantilla, enviarArchivo, marcarLeido, ErrorWhatsApp, ERROR_VENTANA, TIPOS_ARCHIVO } from '../_shared/whatsapp.ts';
import { guardarArchivo } from '../_shared/media.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return error('Método no permitido', 405);
  const sb = admin();
  const yo = await usuario(req, sb);
  if (!yo) return error('Sesión vencida. Volvé a ingresar.', 401);

  // Archivos (audio, foto, video, documento): llegan como multipart/form-data
  if ((req.headers.get('content-type') || '').startsWith('multipart/form-data')) {
    try { return await enviarMultimedia(req, sb, yo.id); } catch (e) { return fallo(e); }
  }

  let b: { accion?: string; lead_id?: number; texto?: string };
  try { b = await req.json(); } catch { return error('Solicitud inválida'); }

  try {
    switch (b.accion) {
      case 'estado':
        return json({ conectado: wa.conectado, simulador: !wa.conectado || Deno.env.get('ALLOW_SIMULATOR') === '1' });

      case 'texto': {
        const texto = String(b.texto || '').trim();
        if (!texto) return error('El mensaje está vacío.');
        if (texto.length > 4096) return error('Máximo 4096 caracteres.');
        const lead = Number(b.lead_id);
        // deno-lint-ignore no-explicit-any
        const prep = await rpc<any>(sb, 'preparar_envio', { p_lead: lead, p_user: yo.id, p_plantilla: false });
        const r = await enviarTexto(prep.wa_id, texto, prep.phone_number_id);
        await rpc(sb, 'registrar_salida', { p_lead: lead, p_user: yo.id, p_texto: texto, p_wa_msg_id: r.id, p_estado: r.simulado ? 'simulado' : 'sent', p_tipo: 'text' });
        return json({ ok: true });
      }

      case 'plantilla': {
        const lead = Number(b.lead_id);
        // deno-lint-ignore no-explicit-any
        const prep = await rpc<any>(sb, 'preparar_envio', { p_lead: lead, p_user: yo.id, p_plantilla: true });
        const p = prep.plantilla || {};
        if (!p.nombre) return error('No hay una plantilla configurada (Configuración → Mensajes automáticos).', 422);
        const vars = p.usa_nombre ? [prep.nombre || 'cliente'] : [];
        const r = await enviarPlantilla(prep.wa_id, p.nombre, p.idioma || 'es_AR', vars, prep.phone_number_id);
        await rpc(sb, 'registrar_salida', { p_lead: lead, p_user: yo.id, p_texto: `[Plantilla: ${p.nombre}]${p.texto ? ' ' + p.texto : ''}`, p_wa_msg_id: r.id, p_estado: r.simulado ? 'simulado' : 'sent', p_tipo: 'template' });
        return json({ ok: true });
      }

      case 'leido': {
        const ult = await rpc<string | null>(sb, 'marcar_visto', { p_lead: Number(b.lead_id), p_user: yo.id });
        if (ult) await marcarLeido(ult, await rpc<string | null>(sb, 'phone_de_lead', { p_lead: Number(b.lead_id) }));
        return json({ ok: true });
      }

      default: return error('Acción desconocida.');
    }
  } catch (e) { return fallo(e); }
});

function fallo(e: unknown) {
  if (e instanceof ErrorNegocio) return error(e.message, 422);
  if (e instanceof ErrorWhatsApp) {
    return error(e.code === ERROR_VENTANA ? 'WhatsApp rechazó el mensaje: la ventana de 24 h está cerrada.' : `WhatsApp no aceptó el mensaje: ${e.message}`, 502);
  }
  console.error('[enviar]', e);
  return error('Error interno. Probá de nuevo.', 500);
}

const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const NOMBRES: Record<string, string> = { audio: 'El audio', image: 'La foto', video: 'El video', document: 'El archivo' };

// deno-lint-ignore no-explicit-any
async function enviarMultimedia(req: Request, sb: any, userId: string): Promise<Response> {
  let fd: FormData;
  try { fd = await req.formData(); } catch { return error('Archivo inválido.'); }
  const archivo = fd.get('archivo');
  const tipo = String(fd.get('tipo') || '');
  const lead = Number(fd.get('lead_id'));
  const texto = String(fd.get('texto') || '').trim().slice(0, 1024);
  const regla = TIPOS_ARCHIVO[tipo];
  if (!regla || !(archivo instanceof File) || !lead) return error('Solicitud inválida.');
  if (!archivo.size) return error('El archivo está vacío.');
  if (archivo.size > regla.max) return error(`${NOMBRES[tipo]} pesa más de ${MB(regla.max)}, el máximo que acepta WhatsApp.`, 413);
  const mime = (archivo.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  if (regla.mimes && !regla.mimes.includes(mime)) return error(`WhatsApp no acepta ese formato de ${tipo === 'image' ? 'foto' : tipo}. Mandalo como documento.`, 415);
  const nombre = (archivo.name || 'archivo').replace(/[\\/\r\n"]/g, '_').slice(0, 120);

  // deno-lint-ignore no-explicit-any
  const prep = await rpc<any>(sb, 'preparar_envio', { p_lead: lead, p_user: userId, p_plantilla: false });
  const datos = new Uint8Array(await archivo.arrayBuffer());
  const blob = new Blob([datos], { type: mime });
  const r = await enviarArchivo(prep.wa_id, tipo, blob, nombre, texto, prep.phone_number_id);
  await guardarArchivo(sb, r.mediaId, datos, mime);
  const cuerpo = tipo === 'document' ? (texto ? `${nombre} — ${texto}` : nombre) : texto;
  await rpc(sb, 'registrar_salida', { p_lead: lead, p_user: userId, p_texto: cuerpo, p_wa_msg_id: r.id, p_estado: r.simulado ? 'simulado' : 'sent', p_tipo: tipo, p_media: r.mediaId });
  return json({ ok: true });
}
