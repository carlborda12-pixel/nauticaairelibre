// Multimedia de WhatsApp guardada en Supabase Storage (depósito privado «media»).
// Meta borra los archivos después de un tiempo: se copian apenas llegan y, si
// falta alguno, se baja de Meta la primera vez que alguien lo abre.
// deno-lint-ignore-file no-explicit-any
import { descargarMedia } from './whatsapp.ts';

const DEPOSITO = 'media';
const ruta = (id: string) => `wa/${id.replace(/[^A-Za-z0-9_-]/g, '')}`;

export async function obtenerMedia(sb: any, id: string): Promise<{ mime: string; datos: ArrayBuffer } | null> {
  try {
    const { data } = await sb.storage.from(DEPOSITO).download(ruta(id));
    if (data) return { mime: data.type || 'application/octet-stream', datos: await data.arrayBuffer() };
  } catch { /* sin copia guardada: se baja de Meta */ }
  const f = await descargarMedia(id);
  if (!f) return null;
  try {
    await sb.storage.from(DEPOSITO).upload(ruta(id), new Blob([f.datos], { type: f.mime }), { contentType: f.mime, upsert: true });
  } catch (e) { console.error('[media] no se pudo guardar', (e as Error).message); }
  return f;
}

export async function guardarMedia(sb: any, id: string | null | undefined): Promise<void> {
  if (!id) return;
  try { await obtenerMedia(sb, id); } catch (e) { console.error('[media]', (e as Error).message); }
}

/** Guarda una copia de un archivo enviado desde el panel, para verlo en el chat aunque Meta lo borre. */
export async function guardarArchivo(sb: any, id: string, datos: Uint8Array, mime: string): Promise<void> {
  try {
    const { error } = await sb.storage.from(DEPOSITO).upload(ruta(id), datos, { contentType: mime, upsert: true });
    if (error) throw error;
  } catch (e) { console.error('[media] no se pudo guardar', (e as Error).message); }
}
