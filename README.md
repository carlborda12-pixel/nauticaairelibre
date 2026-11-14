# Náutica Aire Libre · Leads

Bandeja compartida de WhatsApp para Náutica Aire Libre: un solo número, todas las consultas llegan a los vendedores, el primero que toma o responde se queda con el cliente, y gerencia ve quién atendió, en cuánto tiempo, qué embarcación preguntaron, qué se le respondió y cuántas terminan en venta.

Desarrollado por **ApexTech**.

## Qué hace

| Pedido del cliente | Cómo lo resuelve |
|---|---|
| Un número para todas las publicaciones, historias y anuncios | WhatsApp Cloud API oficial sobre un único número (se puede mantener la app del celular con *coexistencia*) |
| Que la consulta les llegue a los vendedores, a gerencia y a administración | Bandeja web/PWA con avisos push al celular y sonido en el panel |
| El primero que contesta se la queda | Botón **Tomar**, o responder directamente: la toma de forma atómica, así nunca hay dos dueños |
| Si en 20 minutos nadie contesta, que la tome otro | Reloj configurable: si el que la tomó no responde, vuelve a la bolsa y se avisa a todos y a gerencia. Si nadie la toma, alerta a gerencia |
| Saber cuántas consultas entran | Panel de **Métricas** por día, origen y embarcación, con exportación a CSV con las columnas de la planilla |
| Quién contestó y qué contestó | Cada mensaje queda con su autor; historial completo por cliente y línea de tiempo de cada consulta |
| Por qué embarcación consultan | **Links por embarcación**: el mensaje prellenado lleva `(ref C9-IGH)` = producto + origen. Si el cliente escribe a mano, se reconoce el modelo por el texto. En los anuncios Click-to-WhatsApp se lee el anuncio de origen |

Además respeta las reglas de la planilla original:

- **30 días de titularidad:** si el cliente vuelve a escribir, va directo a su vendedor. Se renueva con cada respuesta.
- **Zonas:** Posadas → Jorge, Resistencia → Juanchi, según el código de área. Se puede desactivar desde Configuración.
- **Etapas:** Nueva consulta, Llamada/contacto, Presupuesto enviado, Oferta enviada, Visita, Venta (con monto en USD).

## Probarlo en 1 minuto (modo demo, sin Meta)

```bash
npm install
npm run demo        # crea usuarios + ~37 consultas de ejemplo
npm start           # http://localhost:3000
```

Las claves iniciales quedan en `data/credenciales-iniciales.txt`. Cada usuario tiene que cambiar la suya al primer ingreso. Usuarios: `juanchi`, `jorge`, `cristian` (vendedores), `gerencia`, `admin`.

En **Configuración → Simulador** podés hacer de cuenta que escribe un cliente. Probá con un número 376… (va a Jorge), 362… (va a Juanchi) o 351… (va a la bolsa). Para ver el tiempo real, abrí dos navegadores con distintos vendedores.

`npm test` corre las pruebas de los flujos: toma, reloj de 20 min, titularidad, zonas, horario, ventana de 24 h, métricas, firma del webhook y permisos.

## Demostración pública para el cliente

Con `DEMO_MODE=1`, y siempre que WhatsApp **no** esté conectado, el sistema:

- Carga solo los datos de ejemplo al arrancar.
- Muestra en el login botones para entrar con un clic como cualquier usuario. La clave de todos es `demo2026`.
- Habilita **`/cliente.html`**, un simulador tipo WhatsApp donde el cliente escribe como si fuera un comprador y ve las respuestas del vendedor.
- Pone el reloj en 3 minutos y lo hace correr a cualquier hora, para que se vea funcionar en la prueba.
- Agrega en Configuración el botón **Reiniciar demostración**.

### Publicarla gratis en Render

1. Subí el proyecto a un repositorio de GitHub.
2. En render.com: **New → Web Service**, elegí el repo; Render detecta el `Dockerfile`. Elegí la instancia **Free**.
3. En las variables de entorno poné `DEMO_MODE=1` y `NODE_ENV=production`. No hace falta nada más.
4. Te da una URL `https://algo.onrender.com`. Pasale al cliente esa URL y `https://algo.onrender.com/cliente.html`.

En el plan gratis, si nadie entra durante 15 minutos el servicio se duerme y tarda cerca de un minuto en despertar: abrí el link un minuto antes de mostrarlo. Al dormirse se borra lo que se haya probado y vuelve con los datos de ejemplo, así que se reinicia sola.

### Mostrarla en vivo desde tu compu (sin publicar)

```bash
DEMO_MODE=1 npm start
cloudflared tunnel --url http://localhost:3000   # da un link https://….trycloudflare.com temporal
```

## Puesta en producción

### 1. Servidor

Hace falta un proceso Node **siempre encendido** (por el reloj de 20 min y el tiempo real) y un **disco persistente** (SQLite). Vercel no sirve para esto. Opciones:

- **Railway**: nuevo proyecto desde el repo, agregar un *Volume* montado en `/data`, variables de `.env.example` con `DATA_DIR=/data`. Aprox. USD 5/mes.
- **Render**: Web Service + Persistent Disk en `/data`. El plan gratis se duerme: no sirve.
- **VPS** (DigitalOcean, Hetzner, Contabo): `docker build -t nautica-leads . && docker run -d -p 3000:3000 -v nautica:/data --env-file .env nautica-leads` detrás de Caddy/Nginx con HTTPS.

Requisitos: Node ≥ 22.13 (usa `node:sqlite`, sin dependencias nativas) y HTTPS (obligatorio para Meta y para los avisos push).

### 2. Meta / WhatsApp Cloud API

1. **Meta Business Suite** del cliente → verificar el negocio (recomendado).
2. **developers.facebook.com** → Crear app → tipo *Business* → agregar el producto **WhatsApp**.
3. Agregar el número:
   - **Número nuevo:** se registra directo en la API.
   - **El número actual de WhatsApp Business:** elegir *coexistencia* ("Connect a WhatsApp Business App number") para seguir usando la app del celular con el mismo número. Los mensajes enviados desde el celular aparecen en el panel como "📱 celular", pero **sin autor**: conviene que los vendedores respondan desde el panel.
4. Crear un **usuario del sistema** en Business Settings con permiso sobre la WABA y generar un **token permanente** (`whatsapp_business_messaging` y `whatsapp_business_management`) → `WA_TOKEN`.
5. Copiar el **Phone Number ID** → `WA_PHONE_NUMBER_ID`, y el **App Secret** (Configuración → Básica) → `WA_APP_SECRET`.
6. WhatsApp → Configuración → **Webhook**:
   - URL: `https://TU-DOMINIO/webhook`
   - Token de verificación: el mismo valor que pusiste en `WA_VERIFY_TOKEN`.
   - Suscribir los campos `messages` y, si usan coexistencia, `smb_message_echoes`.
7. Reiniciar el servidor: el cartel "MODO DEMO" desaparece.

Sin `WA_APP_SECRET`, en producción **se rechazan todos los webhooks** (a propósito).

### 3. Plantilla de seguimiento (opcional)

WhatsApp solo permite texto libre hasta 24 h después del último mensaje del cliente. Para retomar contacto más tarde hay que crear y aprobar en Meta una plantilla de categoría *utility* o *marketing*, por ejemplo: `Hola {{1}}, te escribimos de Náutica Aire Libre por tu consulta. ¿Seguís interesado?`. Después se carga su nombre en Configuración. Estas plantillas tienen costo por mensaje según la tarifa de Meta.

### 4. Avisos en el celular

Cada vendedor entra al panel desde el celular, toca **🔔 Activar avisos** y lo agrega a la pantalla de inicio. En iPhone los avisos solo funcionan si la app está agregada a la pantalla de inicio (iOS 16.4 o posterior).

## Estructura

```
src/
  server.js     Express, cabeceras de seguridad, webhook, estáticos
  api.js        API del panel (sesión, leads, métricas, configuración)
  engine.js     Reglas de negocio: alta, asignación, reloj, cierre
  whatsapp.js   Cloud API: firma, parseo de webhooks, envío, multimedia
  catalog.js    Detección de embarcación y origen, links prellenados
  realtime.js   SSE (panel en vivo) + Web Push
  metrics.js    Métricas y exportación CSV
  auth.js       scrypt, cookie firmada, roles, límite de intentos
  db.js         Esquema SQLite y parámetros editables
public/         Panel (HTML/CSS/JS sin build, PWA)
data/catalogo.json   463 productos exportados de la hoja LISTAS de la planilla
test/           Pruebas (node --test)
```

## Seguridad

- Contraseñas con scrypt. Sesión en una cookie HttpOnly firmada con HMAC que se invalida al cambiar la clave.
- Límite de intentos de login, cabecera anti-CSRF y SameSite.
- CSP estricta, sin scripts ni estilos inline.
- El webhook se valida con `X-Hub-Signature-256` y los mensajes duplicados se ignoran.
- Un vendedor no puede ver ni responder conversaciones de otro. Gerencia y administración ven todo.
- Los archivos multimedia pasan por el servidor, que verifica permisos, así el token de Meta nunca llega al navegador.
- El CSV escapa fórmulas para evitar inyección al abrirlo en Excel.

## Pendiente de definir con el cliente

1. ¿Las zonas Posadas y Resistencia siguen vigentes, o todo es "el primero que contesta"? Hoy están activas, con el reloj de 20 min como respaldo.
2. ¿Número nuevo o el actual (coexistencia)?
3. ¿Horario de atención? Por defecto es de lunes a sábado de 8 a 20, y fuera de ese horario el reloj no corre.
4. ¿Gerencia también recibe consultas para atender o solo supervisa? Hoy solo supervisa.
5. Volumen mensual estimado de consultas, para dimensionar costos.
6. Prefijos de área de otras localidades de Misiones y Chaco, si las zonas deben cubrir toda la provincia.
