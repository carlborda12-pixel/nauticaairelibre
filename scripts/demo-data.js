'use strict';
// Carga consultas de ejemplo. Uso: npm run demo   (NO usar en producción)
const config = require('../src/config');
if (!config.demo && process.env.FORZAR !== '1') {
  console.error('WhatsApp está conectado: no cargo datos de prueba. (FORZAR=1 para hacerlo igual)');
  process.exit(1);
}
require('../src/auth').seedUsers();
const { cargarDemo } = require('../src/demo');
console.log(`Listo: ${cargarDemo()} consultas de ejemplo.`);
