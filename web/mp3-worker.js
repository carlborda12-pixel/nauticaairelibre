// Codifica a MP3 mientras se graba (WhatsApp no acepta el formato que graban Chrome y Edge).
// Usa lamejs (LGPL-3.0, vendor/LICENSE-lamejs.txt).
/* global lamejs */
importScripts('vendor/lame.min.js');
const VALIDAS = [48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
let enc = null; let partes = []; let paso = 1;

self.onmessage = (e) => {
  const d = e.data;
  if (d.tipo === 'inicio') {
    // Si la placa de sonido trabaja a 96 kHz o similar, se toma 1 de cada N muestras
    paso = 1; let rate = d.rate;
    while (!VALIDAS.includes(rate) && rate > 48000) { paso++; rate = Math.round(d.rate / paso); }
    if (!VALIDAS.includes(rate)) rate = 48000;
    enc = new lamejs.Mp3Encoder(1, rate, 64); partes = [];
  } else if (d.tipo === 'datos' && enc) {
    const f = d.datos; const n = Math.floor(f.length / paso); const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, f[i * paso])); pcm[i] = v < 0 ? v * 0x8000 : v * 0x7FFF; }
    const b = enc.encodeBuffer(pcm); if (b.length) partes.push(new Uint8Array(b));
  } else if (d.tipo === 'fin' && enc) {
    const b = enc.flush(); if (b.length) partes.push(new Uint8Array(b));
    self.postMessage({ tipo: 'listo', blob: new Blob(partes, { type: 'audio/mpeg' }) });
    enc = null; partes = [];
  }
};
