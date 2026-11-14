'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { db } = require('./db');

const COOKIE = 'nal_sesion';
const SESSION_DAYS = 30;

// ---------- Contraseñas (scrypt) ----------
function hashPassword(pass) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pass, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pass, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const hash = crypto.scryptSync(pass, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(h, 'base64');
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}
function randomPassword() {
  // 10 caracteres fáciles de dictar (sin 0/O, 1/l)
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(10), (b) => abc[b % abc.length]).join('');
}

// ---------- Sesión en cookie firmada ----------
const sign = (data) => crypto.createHmac('sha256', config.sessionSecret).update(data).digest('base64url');
const passVersion = (passHash) => crypto.createHash('sha256').update(passHash).digest('base64url').slice(0, 10);

function createSessionCookie(res, user) {
  const payload = Buffer.from(JSON.stringify({
    uid: user.id, v: passVersion(user.pass_hash), exp: Date.now() + SESSION_DAYS * 864e5,
  })).toString('base64url');
  const value = `${payload}.${sign(payload)}`;
  res.cookie(COOKIE, value, {
    httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: SESSION_DAYS * 864e5, path: '/',
  });
}
function clearSessionCookie(res) { res.clearCookie(COOKIE, { path: '/' }); }

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function userFromRequest(req) {
  const value = readCookie(req, COOKIE);
  if (!value) return null;
  const [payload, mac] = value.split('.');
  if (!payload || !mac) return null;
  const expected = sign(payload);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!data.exp || data.exp < Date.now()) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND activo = 1').get(data.uid);
  if (!user || passVersion(user.pass_hash) !== data.v) return null;
  return user;
}

const publicUser = (u) => u && ({
  id: u.id, nombre: u.nombre, usuario: u.usuario, rol: u.rol,
  recibe_leads: !!u.recibe_leads, activo: !!u.activo, debe_cambiar_pass: !!u.debe_cambiar_pass,
});

// ---------- Middlewares ----------
function requireAuth(req, res, next) {
  const user = userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'Sesión vencida. Volvé a ingresar.' });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  if (req.user?.rol !== 'admin') return res.status(403).json({ error: 'Solo gerencia/administración.' });
  next();
}
// Defensa CSRF adicional a SameSite: toda llamada que modifica exige este header,
// que un formulario de otro sitio no puede enviar sin CORS.
function requireAjaxHeader(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'nal') return res.status(403).json({ error: 'Solicitud rechazada.' });
  next();
}

// Límite de intentos de login por IP + usuario
const attempts = new Map();
function loginRateLimited(key) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
  attempts.set(key, a);
  return a.length >= 8;
}
function registerFailedLogin(key) { (attempts.get(key) || attempts.set(key, []).get(key)).push(Date.now()); }

// ---------- Usuarios iniciales ----------
function seedUsers() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (n > 0) return;
  const iniciales = [
    { nombre: 'Juanchi', usuario: 'juanchi', rol: 'vendedor', recibe: 1 },
    { nombre: 'Jorge', usuario: 'jorge', rol: 'vendedor', recibe: 1 },
    { nombre: 'Cristian', usuario: 'cristian', rol: 'vendedor', recibe: 1 },
    { nombre: 'Gerencia', usuario: 'gerencia', rol: 'admin', recibe: 0 },
    { nombre: 'Administración', usuario: 'admin', rol: 'admin', recibe: 0 },
  ];
  const lines = ['Credenciales iniciales — Náutica Aire Libre (cada uno debe cambiarla al ingresar)', ''];
  const ins = db.prepare('INSERT INTO users(nombre,usuario,pass_hash,rol,recibe_leads,created_at) VALUES(?,?,?,?,?,?)');
  for (const u of iniciales) {
    const pass = config.demoMode ? config.demoClave : randomPassword();
    ins.run(u.nombre, u.usuario, hashPassword(pass), u.rol, u.recibe, Date.now());
    if (config.demoMode) db.prepare('UPDATE users SET debe_cambiar_pass = 0 WHERE usuario = ?').run(u.usuario);
    lines.push(`${u.nombre.padEnd(16)} usuario: ${u.usuario.padEnd(10)} clave: ${pass}`);
  }
  const file = path.join(config.dataDir, 'credenciales-iniciales.txt');
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  console.log(`\n[setup] Usuarios creados. Claves iniciales en ${file} (borralo después de repartirlas).\n`);
}

module.exports = {
  hashPassword, verifyPassword, randomPassword, createSessionCookie, clearSessionCookie,
  userFromRequest, publicUser, requireAuth, requireAdmin, requireAjaxHeader,
  loginRateLimited, registerFailedLogin, seedUsers,
};
