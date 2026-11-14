'use strict';
// Simulador de cliente: hace de cuenta que un comprador escribe al WhatsApp de la empresa.
const $ = (s) => document.querySelector(s);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* idem */ } },
};
let wa = store.get('nal_demo_wa');
let ultimos = '';

function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
const hora = (t) => new Date(t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });

function nuevoNumero(area) {
  const resto = 10 - area.length;
  const dig = crypto.getRandomValues(new Uint8Array(resto));
  let n = Array.from(dig, (x) => x % 10).join('');
  if (n[0] === '0') n = '4' + n.slice(1);
  return `549${area}${n}`;
}

async function cargarAccesos() {
  const r = await fetch('/demo/accesos');
  if (!r.ok) { $('#inicio').replaceChildren(el('div', 'aviso', 'La demostración no está activa en este servidor.')); return; }
  const { productos, origenes } = await r.json();
  $('#origen').replaceChildren(...origenes.map((o) => { const op = el('option', null, o.nombre); op.value = o.codigo; return op; }));
  $('#productos').replaceChildren(...productos.map((p) => {
    const b = el('button', null, p.nombre, el('small', null, 'Abre WhatsApp con el mensaje ya escrito'));
    b.type = 'button';
    b.onclick = () => empezar(`Hola! Quiero información sobre: ${p.nombre} (ref ${p.codigo}-${$('#origen').value})`);
    return b;
  }));
}

function empezar(prellenado) {
  wa = nuevoNumero($('#zona').value);
  store.set('nal_demo_wa', wa);
  store.set('nal_demo_nombre', $('#nombre').value.trim() || 'Cliente de prueba');
  mostrarChat();
  $('#texto').value = prellenado || '';
  $('#texto').focus();
}

function mostrarChat() {
  $('#inicio').hidden = true;
  $('#chat').hidden = false; $('#form').hidden = false;
  $('#sub').textContent = `Escribís como ${store.get('nal_demo_nombre') || 'cliente'} · +${wa}`;
  ultimos = '';
  actualizar();
}

async function actualizar() {
  if (!wa) return;
  const r = await fetch(`/demo/conversacion?wa=${wa}`).catch(() => null);
  if (!r?.ok) return;
  const { mensajes, leido } = await r.json();
  const firma = JSON.stringify([mensajes.map((m) => m.id), leido]);
  if (firma === ultimos) return;
  ultimos = firma;
  const chat = $('#chat');
  const items = [el('div', 'info', '🔒 Simulación: estos mensajes no salen por WhatsApp real.')];
  if (!mensajes.length) items.push(el('div', 'info', 'Enviá tu primer mensaje para que la consulta le llegue a los vendedores.'));
  mensajes.forEach((m, i) => {
    const yo = m.direccion === 'in';
    const esUltimoMio = yo && !mensajes.slice(i + 1).some((x) => x.direccion === 'in');
    const tilde = yo ? el('span', esUltimoMio && leido ? 'r' : null, ' ✓✓') : null;
    items.push(el('div', `b ${yo ? 'yo' : 'emp'}`, m.cuerpo || '', el('span', 'h', hora(m.created_at), tilde)));
  });
  chat.replaceChildren(...items);
  chat.scrollTop = chat.scrollHeight;
}

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = $('#texto').value.trim();
  if (!texto) return;
  $('#texto').value = '';
  const r = await fetch('/demo/mensaje', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wa, nombre: store.get('nal_demo_nombre'), texto }),
  });
  if (!r.ok) { const d = await r.json().catch(() => ({})); alertar(d.error || 'No se pudo enviar.'); $('#texto').value = texto; return; }
  actualizar();
});

function alertar(t) { $('#chat').append(el('div', 'info', t)); }

$('#libre').addEventListener('click', () => empezar(''));
$('#reiniciar').addEventListener('click', () => {
  store.del('nal_demo_wa'); wa = null;
  $('#chat').hidden = true; $('#form').hidden = true; $('#inicio').hidden = false;
  $('#sub').textContent = 'Cuenta de empresa';
});

$('#nombre').value = store.get('nal_demo_nombre') || '';
cargarAccesos();
if (wa) mostrarChat();
setInterval(actualizar, 2000);
