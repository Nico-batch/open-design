# Open Design — historial técnico

El diario del editor, decisión a decisión, desde el fork de `clawnify/open-design`
hasta hoy. Fue el `CLAUDE.md` del repositorio hasta el 2/10/2026, cuando creció a
más de tres mil líneas y se separó: **las reglas para trabajar aquí están en
[`../AGENTS.md`](../AGENTS.md)**, y esto se queda como registro de por qué el código
es como es.

**Cómo se lee.** Va por fases y en orden cronológico, así que una sección posterior
puede corregir a una anterior —la mayoría lo avisa en su cabecera—. Los comentarios
del código citan estas secciones por su número («§9.21», «§10.3»): la numeración se
ha conservado tal cual y no hay que cambiarla. El §8 «Estado actual» es el de la
Fase 1; el estado de hoy está en `../AGENTS.md`.

Dos secciones que abrían este fichero viven ahora en `../AGENTS.md`, para que haya
una sola copia: «Lo que no es tuyo» y «`GET /api/uploads/…` es público a propósito».

## 0. Origen

Fork de [`clawnify/open-design`](https://github.com/clawnify/open-design) en
`https://github.com/Nico-batch/open-design`, clonado en esta carpeta. El plan de arranque —entonces `PLAN.md`, hoy
[`PLAN-ORIGINAL.md`](PLAN-ORIGINAL.md)— estaba ya presente antes del clone y se conservó.

## 1. Arquitectura actual del servidor (tras Fase 1.0)

**Fase 0 encontró que el repo, tal como venía del template, no podía correr fuera de la
plataforma de Clawnify** (ver §1.1 para el detalle histórico de esos hallazgos). Fase 1.0
reemplazó esa capa por completo. Estado actual:

- **`src/server/db.ts`** — usa **`node:sqlite`** (el módulo SQLite nativo incluido en
  Node.js, sin dependencias externas ni compilación nativa) contra un fichero `data.db` en
  la raíz del repo. Al arrancar ejecuta [`schema.sql`](../src/server/schema.sql) completo (es
  idempotente: `CREATE TABLE IF NOT EXISTS` + `INSERT OR IGNORE`), así que crea/actualiza el
  esquema solo. Expone `query/get/run(sql, params)` — misma firma que antes, así que
  [`src/server/index.ts`](../src/server/index.ts) no necesitó cambios en sus queries.
- **`src/server/index.ts`** — usa `OpenAPIHono` de `@hono/zod-openapi` **directamente**
  (antes: `createApp` de `@clawnify/app`, que era solo un envoltorio fino sobre esto mismo
  más un middleware `initDB(c.env)` atado a bindings de Cloudflare). Las rutas no cambiaron.
- **`src/server/serve.ts`** (nuevo) — entrypoint Node real con `@hono/node-server`. Sirve la
  app Hono en `process.env.PORT || 8787`. Si existe `dist/` (build de producción) también
  sirve los estáticos del cliente con fallback a `index.html` para rutas no-`/api` (SPA).
  En dev, `dist/` no existe y Vite sirve el front por separado — tal como antes.
- **`src/server/uploads.ts`** no se tocó — ya era Node puro (`fs`) y ahora corre bajo un
  runtime Node real, así que funciona sin el error de `import.meta.url` que daba bajo
  `workerd` (ver §1.1).
- **`wrangler.toml` se eliminó** — ya no hay ninguna dependencia de Cloudflare Workers/D1 en
  el proyecto (`wrangler`, `@clawnify/app`, `@clawnify/db`, `@clawnify/routes` fuera de
  `package.json`).

### ¿Por qué `node:sqlite` y no `better-sqlite3`?

`PLAN-ORIGINAL.md` y la primera pasada de Fase 0 asumían `better-sqlite3`. Al intentarlo en esta
máquina (Windows, Node 24, sin Visual Studio Build Tools) **falló la compilación nativa**
(`gyp ERR! find VS` — no hay binario prebuilt para esta combinación de Node/plataforma y
no hay toolchain de C++ instalada). `node:sqlite` es un módulo **incluido en Node.js**
(disponible sin flag desde esta versión: `node --help | grep sqlite` → `--no-experimental-sqlite`,
es decir, viene *activado* por defecto), con la misma forma de API
(`db.prepare(sql).all/get/run(...params)`) — cero dependencias nativas, cero toolchain que
instalar, y encaja mejor con "VPS ligero, sin dependencias que puedan romperse en el build".

**Contrapartida a anotar para la Fase 4 (Dockerfile):** `node:sqlite` requiere **Node ≥ 22.5**
(idealmente Node 24 LTS, la misma que esta máquina de desarrollo), no el "Node 20+" que
`PLAN-ORIGINAL.md` §4 mencionaba de pasada. Hay que fijar la imagen base del Dockerfile a `node:24-slim`
(o superior) en vez de una imagen Node 20.

### 1.1 Historial: por qué se cambió (hallazgos originales de Fase 0)

Esta subsección documenta el problema tal como se encontró, por si hace falta reconstruir
el razonamiento. **Ya está resuelto** — no requiere acción.

`src/server/db.ts` era un re-export de `@clawnify/db` (paquete npm privado de Clawnify).
Ese paquete solo sabía hablar con `env.DB` (binding D1 de Cloudflare Workers) o
`env.STORAGE` (binding propietario "Clawnify Storage capability", la plataforma
`app.clawnify.com`) — ninguna ruta a SQLite plano. `@clawnify/app` (usado vía `createApp`)
inyectaba un middleware que llamaba `initDB(c.env)` en cada request; `c.env` solo existe
bajo el runtime de Cloudflare Workers/Miniflare, no en Node plano. `wrangler.toml` confirmaba
el target D1, y `clawnify.json` confirmaba que el repo estaba pensado para desplegarse en la
plataforma de Clawnify, que provisiona D1/storage automáticamente.

Además, **`pnpm run dev` (el del template original, sin tocar nada) fallaba al arrancar la
API**, incluso en local:

```
[ui] VITE v6.4.1 ready in 879ms — http://localhost:5173/   (esto sí arrancaba)
[api] ⎔ Starting local server...
[api] X [ERROR] service core:user:open-design: Uncaught TypeError:
      The "path" argument must be of type string or an instance of URL. Received undefined
      at fileURLToPath (node-internal:internal_url:155:15)
[api] X [ERROR] The Workers runtime failed to start.
[api] wrangler dev --port 8787 exited with code 1
```

Causa: `src/server/uploads.ts` calculaba `__dirname` con
`dirname(fileURLToPath(import.meta.url))` a nivel de módulo. Bajo `workerd` (el runtime de
`wrangler dev`), `import.meta.url` no se resuelve como en Node y `fileURLToPath` recibía
`undefined`. El propio template mezclaba un módulo de almacenamiento Node/`fs` con un
runtime (`workerd`/D1) donde ese `fs` no tiene sentido — solo funcionaba de verdad en la
plataforma de Clawnify.

Ambos problemas (capa de datos y `uploads.ts`) se resolvían con el mismo movimiento: dejar
de usar `wrangler dev`/`workerd` y correr Node plano. Eso es lo que hace §1 ahora.

### 1.2 Gotcha de Windows: `concurrently` + `tsx watch` pierde el output del hijo

Al montar el script `dev` inicialmente con `tsx watch src/server/serve.ts` (para reiniciar
el servidor al guardar), el proceso `[api]` nunca imprimía nada bajo `concurrently` en este
entorno (Windows + Git Bash) — ni error, ni el mensaje de arranque; el puerto `:8787` no
llegaba a abrirse. Aislado con pruebas: `tsx watch ...` funciona perfecto invocado solo
(`npx tsx watch ...` o el `.CMD` de `node_modules/.bin` directamente), y `concurrently` con
`tsx` **sin** `watch` también funciona bien — el problema es específico de la combinación
`concurrently` + `tsx watch` en Windows (probablemente por cómo `tsx watch` reexpone stdio
de su proceso hijo). **Solución aplicada:** el script `dev` usa `tsx` sin `watch`. Se pierde
el auto-restart del servidor al editar `src/server/*`; para desarrollo activo del backend,
reiniciar `pnpm run dev` a mano tras cada cambio (o correr `tsx watch src/server/serve.ts`
en una terminal aparte, fuera de `concurrently`, si hace falta el auto-restart).

## 2. Cómo arrancar en local

```bash
pnpm install
pnpm run dev
```

- Arranca `vite` (front, `:5173`) y `tsx src/server/serve.ts` (API, `:8787`) en paralelo vía
  `concurrently`. Vite proxea `/api/*` a `:8787` ([`vite.config.ts`](../vite.config.ts)).
- **Verificado end-to-end** (Fase 1.0): `GET/POST /api/designs`, `GET /api/templates`
  responden con datos reales desde `data.db`; el front en `:5173` carga y su proxy `/api`
  llega al servidor Node correctamente.
- `data.db` se crea solo en la raíz del repo al primer arranque (ya está en `.gitignore`
  junto a `data.db-wal`/`data.db-shm`, los ficheros de modo WAL de SQLite).
- Para producción (o para probar el build): `pnpm run build` (genera `dist/`) y luego
  `pnpm run start` (`tsx src/server/serve.ts`, que al detectar `dist/` sirve el cliente
  compilado además de la API).
- `pnpm install` puede requerir aprobar builds nativos la primera vez — ver
  `pnpm-workspace.yaml` → `allowBuilds` (`esbuild: true` para vite/tsx; `canvas`/`sharp` en
  `false`, son opcionales de `fabric`/`jsdom` que no usamos).

## 3. Estructura del código

```
src/
├── server/
│   ├── index.ts     — todas las rutas Hono/OpenAPI (designs, pages, templates, uploads)
│   ├── db.ts         — node:sqlite contra schema.sql (ver §1)
│   ├── serve.ts      — entrypoint Node (@hono/node-server), dev y producción
│   ├── uploads.ts    — uploads a filesystem local (Node puro, fs)
│   ├── auth.ts        — Basic Auth de la app (ver §10)
│   ├── fuentes/       — de dónde salen los registros y a dónde vuelve el arte (§12)
│   │   ├── tipos.ts     — los tipos compartidos y la interfaz `Fuente`
│   │   ├── twenty.ts    — cliente GraphQL de Twenty (ver §9)
│   │   ├── directus.ts  — cliente REST de Directus
│   │   └── index.ts     — elige una con la variable `FUENTE`
│   └── schema.sql    — DDL + seed de templates (SQL estándar, portable)
└── client/
    ├── main.tsx, app.tsx       — bootstrap Preact; main.tsx importa fonts.css
    ├── fonts.css               — @font-face autoalojado (38 caras, subset latin) + emoji
    ├── context.tsx             — EditorContext + CANVAS_SIZES (presets IG)
    ├── types.ts, api.ts        — tipos y fetch al backend
    ├── lib/
    │   ├── logo.ts             — capa de logo fijo: applyLogoToCanvas/withoutLogo/isLogoObject
    │   ├── background.ts       — capa de fondo: findBackgroundImage/makeBackgroundInteractive (§9.12)
    │   ├── fonts.ts            — carga y re-medición de webfonts en canvas (§9.13 bug B)
    │   ├── workspace.ts        — margen de trabajo + recorte de exportación (§9.13 bug C)
    │   ├── effects.ts          — legibilidad del texto sobre foto: blur/oscurecido/velo (§9.14)
    │   ├── text-styles.ts      — formato por rango de caracteres dentro de un texto (§9.21)
    │   ├── text-effects.ts     — sombra, resplandor, hueco y fondo del texto (§9.24)
    │   ├── enhance.ts          — receta "Mejorar": acabado de noticia local (§9.25)
    │   ├── snapping.ts         — imán de arrastre a las guías de centro, escape con Ctrl (§9.23)
    │   ├── event-fields.ts     — campos de un evento → texto publicable, fechas (§9.26)
    │   ├── event-template.ts   — plantilla de eventos: bloques, modos, temas (§9.26/§9.27)
    │   ├── news-fields.ts      — secciones de una noticia y la cuenta del pie (§9.28)
    │   ├── news-template.ts    — plantilla opcional de noticias: una foto a página completa,
    │   │                         nítida arriba y difuminada abajo, chip, titular y pie sobre
    │   │                         la parte difuminada (§9.28/§9.29/§9.30)
    │   ├── palette.ts          — colores de marca + muestras de los selectores (§9.29)
    │   └── layers.ts           — el modelo del panel de capas: nombres, candado, orden (§9.32)
    │   (workspace.ts aloja además el contenedor del textarea oculto de Fabric, §9.22)
    ├── hooks/
    │   ├── use-canvas.ts       — toda la lógica de Fabric.js: texto, formas, imágenes,
    │   │                         fondo (cover/contain), undo/redo, resize, zoom, negrita
    │   │                         por selección, exportPNG, serialización (sin el logo)
    │   ├── use-designs.ts      — CRUD de diseños/páginas contra la API
    │   └── use-router.ts       — router mínimo, parsea `/design/:id`
    └── components/
        ├── editor.tsx, canvas-area.tsx, page-canvas.tsx, pages-bar.tsx
        ├── guides-overlay.tsx      — guías de centro imantadas, capa DOM fuera de Fabric (§9.23)
        ├── event-panel.tsx         — sección "Evento" del sidebar izquierdo (§9.26)
        ├── news-panel.tsx          — sección "Noticia" del sidebar izquierdo (§9.28/§9.30)
        ├── layers-panel.tsx        — sección "Capas": pila de objetos de la página (§9.32)
        ├── color-field.tsx         — selector de color con muestras de marca (§9.29)
        ├── left-sidebar.tsx, right-sidebar.tsx, toolbar.tsx
        ├── home.tsx, design-list.tsx, template-card.tsx

public/
├── fonts/<Familia>/<peso>.woff2   — fuentes autoalojadas (servidas por Vite/estático)
└── logo.png                       — logo de marca (faro blanco, fondo transparente, 500x500;
                                      su colocación depende de la plantilla, ver §9.28)

Dockerfile, .dockerignore   — build multi-stage para Dokploy (ver §11)
```

## 4. Editor a medida (Fase 1 — completada)

| Tarea del plan | Estado / dónde vive |
|---|---|
| Presets de tamaño IG (1080×1080, 1080×1350, 1080×1920) | Hecho — [`src/client/context.tsx`](../src/client/context.tsx) `CANVAS_SIZES`. Las 4 medidas LinkedIn se quitaron. |
| Logo fijo arriba-derecha | Hecho — [`src/client/lib/logo.ts`](../src/client/lib/logo.ts) (`applyLogoToCanvas`/`withoutLogo`/`isLogoObject`). Capa `fabric.FabricImage` bloqueada (`selectable:false, evented:false, lockMovementX/Y:true`), marcada con `_isLogo`, recolocada en `setCanvasSize`/`loadTemplate`/undo-redo, **excluida** de todo lo que se persiste (save, historial) vía `withoutLogo`, e **incluida** en el export porque `exportPNG` lee el canvas en vivo. Usa el logo real de marca (`public/logo.png`, faro blanco, fondo transparente) — para cambiarlo, solo sustituir el archivo/`LOGO_URL` en `logo.ts`, no hay que tocar lógica; el archivo debe tener canal alfa real (RGBA), un JPG opaco se ve como un cuadro sólido encima del fondo. |
| Negrita en selección (estilos por carácter) | Hecho, y **generalizado en §9.21** a color, tamaño, tipografía, cursiva, subrayado y contorno. `toggleBold` conserva su comportamiento (aplica al rango seleccionado si el `Textbox` está en edición, al cuadro entero si no) pero ahora escribe a través de `applyTextStyle`, que es el único punto por el que pasa el formato de texto. |
| Fuentes autoalojadas | Hecho — `public/fonts/<Familia>/<peso>.woff2` (36 archivos, solo subset *latin*, cubre acentos/ñ del español) + [`src/client/fonts.css`](../src/client/fonts.css) (`@font-face` generado, importado desde `main.tsx`). Se quitó `WebFont.load` de `app.tsx`, el `<link>` de Google Fonts de `index.html`, y la dependencia `webfontloader`. |
| Encaje imagen origen (cover/contain) | Hecho — `fitBackgroundImage` en `use-canvas.ts`, con `setBackground(type, value, fit)` y `setBackgroundImageFit(fit)` para cambiar el encaje sin re-subir. UI: dos botones Cover/Contain en `left-sidebar.tsx` (sección Bg). El color de fondo del canvas ya sirve de "letterbox" para `contain`. Además el fondo se puede **arrastrar y redimensionar a mano** (§9.12); Cover/Contain hacen de reset. |
| Export PNG (cliente, 2x) | Sin cambios de fondo — sigue en [`use-canvas.ts`](../src/client/hooks/use-canvas.ts) `exportPNG`, `multiplier: 2`. Pendiente para Fase 2: exponer el `dataURL`/blob en vez de forzar `<a download>`, para el flujo con Twenty/n8n. |
| Quitar plantillas/tamaños LinkedIn | Hecho — seed de `templates` vaciado en [`schema.sql`](../src/server/schema.sql) (las 6 plantillas `category: 'linkedin'` fuera). `templates` devuelve `[]`; `home.tsx` ya maneja ese caso (sección oculta si `templates.length === 0`). No había librería de stickers/SVG separada que quitar. |

### 4.1 Bug preexistente encontrado y arreglado durante la verificación

Al probar el editor real en navegador (no solo `tsc`/build) aparecieron dos problemas —
ninguno estaba en el plan, los dos bloqueaban el flujo básico de crear-un-diseño-y-editar:

1. **Diseño nuevo se abría sin páginas.** `createDesign`/`createFromTemplate` en
   [`use-designs.ts`](../src/client/hooks/use-designs.ts) seteaban `activeDesign` con la
   respuesta del `POST` (que no trae `pages`), y como el `id` ya coincidía, el efecto que
   dispara `loadDesign` en `app.tsx` nunca se ejecutaba — el diseño se abría con `pages: []`
   y ninguna página visible hasta recargar. Arreglado: ambas funciones ahora hacen un
   `GET /api/designs/:id` justo después de crear (`activateCreatedDesign`) para poblar
   `pages`/`activePageId` de verdad. **Bug del template original, no introducido en Fase 1**,
   pero lo heredaba cualquier flujo nuevo.
2. **`{ ...selectedObject }` rompía el panel derecho tras la primera edición.** El spread de
   un objeto Fabric produce un objeto plano (pierde el prototipo), así que
   `selectedObject instanceof fabric.Textbox` pasaba a `false` en el siguiente render y
   `right-sidebar.tsx` mostraba el panel de "Shape" (genérico) en vez de "Text" tras cambiar
   *cualquier* propiedad (tamaño de fuente, color, negrita...). Arreglado con
   `cloneWithPrototype` (`Object.assign(Object.create(Object.getPrototypeOf(obj)), obj)`) en
   `use-canvas.ts`, que da una referencia nueva (dispara el re-render) sin perder la clase.
   **También preexistente** — reproducible con un simple cambio de tamaño de fuente en el
   template original, antes de tocar `toggleBold`.

Verificado con Playwright (headless Chromium) contra `pnpm run dev` real: sin errores de
consola, dropdown de tamaños con exactamente los 3 presets IG, logo visible en el canvas,
negrita por selección persistida correctamente, panel de texto estable tras editar.

## 5. Hallazgos de seguridad (para Fase 3)

> **Resueltos en Fase 3** (ver §10) — se dejan documentados aquí como hallazgo histórico:
> whitelist de subida permitía SVG, y no había ninguna autenticación en `/api/*`.

- **Sanitización de nombre de fichero al leer** (`uploads.ts`, función `sanitize`) existe y
  es razonable (whitelist de caracteres), pero **no se aplica al escribir** (`putUpload` usa
  el `filename` generado con timestamp+random, así que en la práctica no hay input de
  usuario en el nombre al guardar — solo la extensión viene del cliente).
- **CORS/tainted canvas**: resuelto — la imagen de origen de Twenty se proxea por
  `GET /api/news/:id/image` (mismo origen), no se carga cross-origin directamente.

## 6. `pnpm audit`

Estado en Fase 0 (con `@clawnify/*` + `wrangler` todavía en el árbol): 62 advisories totales,
51 en producción. Tras quitar `wrangler`/`@clawnify/*`/`better-sqlite3`/`webfontloader`
(Fase 1): **55 advisories totales, 52 en producción** (`3 low | 31 moderate | 17 high | 1
critical` en prod). Apenas bajó porque casi todo el volumen nunca vino de esa cadena — viene
de **`fabric` → `jsdom`/`canvas` → `@mapbox/node-pre-gyp` → `tar`** (código Node-side de
Fabric para SSR/tests, no usado en el bundle de navegador), que sigue igual porque `fabric`
sigue siendo una dependencia real (es el motor del canvas).

**Lectura para el plan:** ninguna de las vulnerabilidades de `fabric`→`jsdom` es explotable
en producción tal como se despliega (Node plano sirviendo el bundle de Vite ya compilado,
sin `jsdom`/`tar` ejecutándose en runtime). El riesgo real es *supply chain*, no runtime.
`PLAN-ORIGINAL.md` §6 pide "`pnpm audit` limpio y versiones fijadas" — dado que el upstream no
parcheará esto, conviene automatizar Renovate/Dependabot (Fase 5) pronto.

## 7. Otras discrepancias con `PLAN-ORIGINAL.md` a tener en cuenta

- El prompt de arranque (§10) menciona puertos `:5178`/`:3006` que no coinciden con la
  configuración real (API `:8787`, Vite `:5173`).
- `agent.md` y `clawnify.json` describen el propósito/deploy original de la plantilla
  (LinkedIn, Canva-like, plataforma Clawnify) — quedarán desactualizados cuando se reenfoque
  a Instagram/Twenty y ya no aplique el despliegue vía Clawnify; limpiar en Fase 1.
- `PLAN-ORIGINAL.md` §4 asumía Node 20+ para el Dockerfile; con `node:sqlite` el mínimo real es
  Node ≥ 22.5 (usar Node 24 LTS) — ver §1.

## 8. Estado actual

**Fase 1 completa** (servidor Node plano + editor a medida, ver §1 y §4). Verificado en
navegador real (Playwright headless), no solo `tsc`/build: crear diseño, tamaños IG, logo,
negrita por selección con persistencia correcta, cover/contain — todo probado end-to-end
sin errores de consola. `data.db`/`data.db-wal`/`data.db-shm` se limpiaron antes de dejar el
repo (se recrean solos al arrancar).

**Logo de marca:** `public/logo.png` (faro blanco, **fondo transparente**, 500×500 RGBA,
provisto por el usuario desde `img_custom/logow-removebg.png`, ahora en `.gitignore`
porque tiene otros archivos personales sueltos, no solo el logo). Reemplaza a la versión
inicial en JPG (`logo.jpg`, fondo negro) — un JPG no tiene canal alfa, así que se veía
como un cuadro negro opaco encima de la imagen de fondo en vez de solo el faro. `logo.ts`
exige que el archivo tenga transparencia real (RGBA); si se vuelve a cambiar el logo,
confirmar que el nuevo export también la tiene.

**Fase 3 completa** (seguridad/hardening a nivel app, ver §10).

**Fase 4 completa por el lado del repo** (`Dockerfile` + `.dockerignore`, ver §11) —
build y arranque verificados localmente con `docker build`/`docker run` (auth, health
check, usuario no-root, persistencia en `/data`, todo probado, no solo leído). El Basic
Auth de la app (Fase 3) se amplió durante esta fase a **toda** la app, no solo `/api/*`
(ver §10.1) — al ser el único requisito real de acceso, el middleware de Traefik queda
como opcional (§11.4), simplificando lo que hay que tocar en el panel de Dokploy. Falta
la parte que solo se puede hacer con acceso real a ese panel: crear la Application, pegar
las env vars, montar el volumen, poner el dominio — nada de eso es código de este repo,
son pasos manuales del usuario en su infraestructura.

**Sin decidir todavía (activos reales, no solo código):**
- Fuentes de marca definitivas — hoy autoalojadas las mismas 10 familias que traía el
  template (Google Fonts, descargadas y servidas localmente).
- Dominio real del editor una vez desplegado — determina `PUBLIC_BASE_URL` y la URL final
  del enlace de Twenty (§9.7); hasta entonces sigue apuntando a `localhost`.
- Nombre de servicio interno de Twenty en Dokploy, para la optimización de red interna
  opcional de §11.5 (no bloqueante).

## 9. Fase 2 — Integración con Twenty (completa, sin n8n)

**Alcance real, distinto del `PLAN-ORIGINAL.md` original:** este editor solo diseña y **sustituye
la imagen en Twenty**. No publica en redes sociales — eso lo hace otro flujo, totalmente
aparte, que el usuario gestiona por su cuenta. Por eso **no hay n8n en este flujo**: se
descartó el `POST /api/publication/:id/render → webhook n8n` que preveía `PLAN-ORIGINAL.md` §3,
porque no existe (ni hace falta) un paso de "publicar" aquí.

### 9.1 Objetos y campos reales en Twenty (verificado por introspección GraphQL en vivo)

> El editor sirve a **dos** objetos del CRM, no solo a `News` — ver §9.19 para `Events`.
> Esta sección describe `News`, que fue el primero y sigue siendo el caso por defecto.

- Objeto: **`News`** (query singular `news(filter: {...})`, plural `newss`).
- `imagen` (Files, puede ser `null`) — imagen de origen. Su URL viene con un **token
  firmado de corta duración** (~24h) — nunca cachear esa URL, pedirla en el momento.
- `title` (RichText) — se usa el subcampo `title.markdown` como texto por defecto.
- `imagenEditada` (Links, campo creado por el usuario para este proyecto) — aquí se
  escribe la URL pública del PNG exportado. Shape de escritura:
  `updateNews(id, data: { imagenEditada: { primaryLinkUrl, primaryLinkLabel } })`.
- No se toca ningún campo de estado (`estado` existe en el objeto pero es cosa de un
  workflow propio del usuario, fuera de este editor).

### 9.2 Por qué no se sube como fichero (`imagen`) sino como Link (`imagenEditada`)

Se investigó a fondo (código fuente de Twenty en GitHub) cómo subir un fichero al campo
`imagen` (tipo Files) vía API. Conclusión: **no hay forma viable con esta instancia**.
El flujo "oficial" más reciente de Twenty (`createFileUpload` → `PUT` bytes →
`completeFileUpload`) y el legacy anterior (`uploadFilesFieldFile`) **no existen en el
esquema GraphQL de esta instancia** (confirmado por introspección real, dos veces — 302
mutations totales, ninguna de subida). La REST API tampoco lo resuelve (`PATCH /newss/{id}`
solo acepta JSON con un `fileId` ya existente, mismo problema). O es una versión de Twenty
más antigua con un mecanismo distinto no documentado, o requiere sesión de usuario en vez
de API key. **Decisión del usuario:** en vez de perseguir ese endpoint, creó un campo nuevo
`imagenEditada` de tipo Links y el editor escribe ahí una URL pública propia — cero
problema de subida de ficheros a Twenty, y probado end-to-end contra su CRM real.

**Requisito obligatorio del usuario:** esa URL debe ser accesible por `GET` público, sin
auth. Hoy `/api/uploads/:filename` no tiene ninguna autenticación (ver hallazgo de
seguridad heredado de Fase 0), así que ya lo cumple — verificado con un `curl` sin ninguna
cabecera. **Ojo para la Fase 3** (proteger `/api/*`): esta ruta concreta tiene que quedar
**excluida** de cualquier middleware de auth que se añada, o esta integración se rompe.

### 9.3 Endpoints nuevos (`src/server/index.ts` + `src/server/twenty.ts`)

- `GET /api/news/:id` — `{ id, title, imageUrl }`; `imageUrl` es siempre nuestra propia
  ruta de proxy (`/api/news/:id/image`), nunca la URL firmada de Twenty directamente.
- `GET /api/news/:id/image` — proxea los bytes reales desde Twenty (evita *tainted
  canvas* y no expone el token firmado al navegador).
- `POST /api/designs/from-news/:newsId` — *find-or-create*: si ya existe un `design` con
  ese `twenty_record_id` lo devuelve (con páginas), si no lo crea. Abrir el enlace de la
  misma noticia dos veces retoma el mismo borrador, no crea uno nuevo cada vez.
- `POST /api/news/:id/publish-image` — recibe el PNG exportado (multipart), lo guarda con
  el mismo mecanismo que `/api/uploads`, y escribe la URL pública en `imagenEditada`.

`src/server/db.ts`/`schema.sql`: la tabla `designs` tiene ahora `twenty_record_id TEXT`
con índice único (parcial, solo cuando no es `NULL`) — un diseño por noticia.

### 9.4 Frontend

- `src/client/hooks/use-router.ts` expone `recordId` (de `?recordId=` en la URL, cualquier
  ruta — pensado para `/edit?recordId=<id>`).
- `src/client/app.tsx`: si hay `recordId` y no hay `designId` todavía, llama a
  `openFromNewsRecord` (→ `POST /api/designs/from-news/:id`) y navega a `/design/:id`.
- **Imagen de origen: se refresca en CADA apertura del editor**, no solo la primera vez
  (cambiado tras el feedback del usuario — la "Imagen" en Twenty puede reemplazarse
  después de guardar un borrador si no encajaba, y el editor debe reflejar siempre la
  versión actual, no una copia congelada de la primera vez que se abrió). Vive en
  `src/client/components/page-canvas.tsx`, no en `app.tsx` (donde vivía antes) — tiene
  que ejecutarse **después** de que `loadFromJSON` termine de cargar el `canvas_json`
  guardado de esa página, porque `loadFromJSON` sustituye todo el contenido del canvas:
  si el refresco se dispara antes (p. ej. a través del "canvas activo" de
  `use-canvas.ts`, que no da ninguna garantía de orden frente a esa carga async), la
  imagen recién puesta se borraría en cuanto `loadFromJSON` resolviera. Por eso
  `setBackground`/`addText` de `use-canvas.ts` se separaron en una parte "resuelve cuál
  es el canvas activo" (sin cambios de comportamiento para el resto del editor) y una
  parte parametrizada por canvas explícito (`applyBackgroundToCanvas`/
  `applyTextToCanvas`, nuevas, expuestas por el contexto) que `page-canvas.tsx` llama
  directamente sobre su propio canvas, encadenada dentro del mismo `.then()` de la carga
  — así queda garantizado el orden sin necesitar ninguna señal/callback nueva entre
  componentes.
  El título por defecto **sigue aplicándose solo la primera vez** (página en
  blanco, `canvas_json === "{}"`) — solo la imagen se refresca siempre; si el operador ya
  escribió texto, no se toca. (Desde §9.28 ese "título por defecto" de una noticia ya no
  es un cuadro de texto suelto sino la plantilla entera; la condición de cuándo se aplica
  no ha cambiado.) Solo se aplica en la página principal (`pages[0]`) del
  diseño, igual que antes. Verificado con Playwright: tras guardar contenido y refrescar
  la página del navegador, se repiten las llamadas a `GET /api/news/:id` y
  `GET /api/news/:id/image`, el título y una forma añadida a mano se conservan sin
  duplicarse, y `bgSrc` del objeto de fondo en el canvas sigue apuntando al proxy
  correcto — sin errores de consola.
- Botón **"Guardar en Twenty"** en el toolbar (visible solo si el diseño tiene
  `twenty_record_id`): exporta la imagen (`exportUploadBlob` en `use-canvas.ts`, devuelve
  un `Blob` en vez de forzar la descarga) y la sube vía `publish-image`. **JPEG, no
  PNG** (a diferencia del botón "Export" normal, que sigue en PNG) — el canvas siempre
  tiene fondo opaco (color o imagen con cover/contain), así que no hay transparencia que
  perder, y un PNG 2x de un diseño con foto de fondo puede pesar 5-10+ MB, mucho más
  frágil en producción (memoria del contenedor, proxies de por medio) que el mismo diseño
  en JPEG (`quality: 0.92`) — verificado: el mismo diseño de prueba pasó de 6.5 MB en PNG
  a 750 KB en JPEG. El servidor (`POST /api/news/:id/publish-image`) detecta el mime real
  del blob recibido (`file.type`) en vez de asumir PNG, así que sigue funcionando si
  algún día se manda otro formato.

### 9.5 Verificado end-to-end contra el Twenty real (`crm.elfarodealicante.com`)

Con Playwright: `/edit?recordId=<news real>` → navega al editor → imagen y título reales
precargados → clic en "Guardar en Twenty" → `imagenEditada` actualizado en Twenty (leído
de vuelta por GraphQL para confirmarlo) → la URL escrita responde `200` a un `curl` sin
cabeceras de auth. Datos de prueba limpiados después (campo `imagenEditada` revertido a
vacío en el registro usado para probar).

**Pendiente, no bloqueante para seguir desarrollando:** `PUBLIC_BASE_URL` hoy apunta a
`http://localhost:8787` (solo sirve para probar la mecánica en local). Para que Twenty
pueda hacer `GET` de verdad desde fuera hace falta el dominio público real — se resuelve
solo en la Fase 4 (despliegue) o con un túnel temporal si se quiere probar antes.

### 9.6 Variables de entorno nuevas

`.env` (no commiteado) y `.env.example` (documentado, sin valores):
- `TWENTY_API_URL` — `https://crm.elfarodealicante.com`.
- `TWENTY_TOKEN` — API key de workspace completo (Settings → API & Webhooks en Twenty).
  **No tiene alcance limitado a `News`** — Twenty no ofrece API keys con permisos
  granulares por objeto; es un secreto de servidor de acceso total al workspace, tratarlo
  como tal (nunca en el cliente, nunca commiteado).
- `PUBLIC_BASE_URL` — base para construir la URL pública de `imagenEditada`.

`package.json`: `dev`/`start` ahora usan `tsx --env-file-if-exists=.env` (flag nativo de
Node ≥ 20.6, sin dependencia `dotenv`) para cargar `.env` automáticamente; no falla si el
fichero no existe (alguien sin Twenty configurado puede seguir usando el editor solo).

### 9.7 Punto de entrada desde Twenty

Campo tipo **Link** en la ficha del registro, apuntando a:

```
https://<DOMINIO-DEL-EDITOR>/edit?recordId={{id}}&objectType=news                 ← post de una News
https://<DOMINIO-DEL-EDITOR>/edit?recordId={{id}}&objectType=event                ← post de un Event
https://<DOMINIO-DEL-EDITOR>/edit?recordId={{id}}&objectType=news&format=story    ← story de una News
https://<DOMINIO-DEL-EDITOR>/edit?recordId={{id}}&objectType=event&format=story   ← story de un Event
```

Los dos parámetros extra son **opcionales**: `objectType` vale `news` por defecto y `format`
vale `post`, así que los enlaces que ya existían en las fichas (sin ninguno de los dos) siguen
funcionando tal cual — ver §9.19 y §9.35. En el CRM viven en dos campos Link distintos:
`editarImagen` (el post, ya relleno) y `editarImagenStory` (la story, pendiente de rellenar).

`<DOMINIO-DEL-EDITOR>` depende del despliegue de la Fase 4 (ver §11 — dominio público +
Basic Auth de app, sin middleware de Traefik necesario). **Para probarlo ya, en local:**
`http://localhost:5173/edit?recordId=<id>` (con `pnpm run dev` corriendo) — funciona igual
que en producción salvo que el campo `imagenEditada` no será accesible desde fuera de esta
máquina hasta que exista el dominio real. Rellenar el campo Link con el `id` de cada
registro es manual por ahora (bajo volumen, per lo que dijo el usuario sobre el campo de
estado); automatizarlo con un Workflow de Twenty (fórmula `CONCAT` sobre `record.id`) es
un afinado de Fase 5, no bloqueante.

### 9.8 Manejo de errores de red más robusto (`api.ts`, `use-designs.ts`, `twenty.ts`)

Tras un reporte del usuario de un `Failed to fetch` genérico al pulsar "Guardar en
Twenty", que no se pudo reproducir de forma determinista (probado varias veces contra el
Twenty real, siempre completó correctamente) — la teoría más plausible es una colisión
de puertos/proceso: durante esta misma sesión se reinició el servidor de dev
(`:5173`/`:8787`) muchas veces para pruebas de Docker y de la Fase 4, así que si había una
pestaña del navegador abierta contra esos mismos puertos en ese momento, una petición
podía caer justo cuando el servidor estaba reiniciando — eso sí produce un `Failed to
fetch` real (fallo de conexión), sin ser un bug de la app.

Aun así, la investigación destapó un bug real y independiente: **cualquier respuesta de
error que no sea JSON rompía el manejo de errores en el cliente.** El Basic Auth de Hono
devuelve el cuerpo de un `401` como texto plano (`"Unauthorized"`), no JSON — tanto
`api()` (`src/client/api.ts`) como `publishToTwenty` (`src/client/hooks/use-designs.ts`)
hacían `await r.json()` sin capturar el fallo de parseo, así que un `401` (sesión
caducada, credenciales incorrectas, etc.) se mostraba como
`SyntaxError: Unexpected token 'U', "Unauthorized" is not valid JSON` en vez de un
mensaje explicable. Reproducido y confirmado con Playwright usando credenciales
incorrectas a propósito.

Arreglado en los tres sitios que hablan con el exterior:
- `src/client/api.ts` (`api()`, usado por casi todo el frontend): `fetch()` envuelto en
  `try/catch` (fallo de red real → mensaje claro en vez de dejar pasar el `TypeError`
  crudo de "Failed to fetch"); `r.json()` envuelto en `try/catch` (respuesta no-JSON no
  rompe nada); `401` específicamente → "Sesión expirada o credenciales inválidas —
  recarga la página e inicia sesión de nuevo."
- `src/client/hooks/use-designs.ts` (`publishToTwenty`): mismo patrón, no reutiliza
  `api()` directamente porque manda `multipart/form-data` (un `Blob`), no JSON.
- `src/server/twenty.ts` (`twentyGraphQL`, usado por `fetchNews` y
  `setNewsEditedImage`): se le añadió `signal: AbortSignal.timeout(15000)`. Sin esto, una
  Twenty lenta o caída dejaba la petición del servidor colgada indefinidamente — el
  navegador nunca recibe respuesta hasta que algún timeout intermedio (el proxy de Vite
  en dev, Traefik en producción) corta la conexión por su cuenta, lo cual desde el
  cliente se ve exactamente como un `Failed to fetch` sin ninguna pista de la causa real.
  Ahora falla rápido con un mensaje explícito ("Twenty no respondió a tiempo").

Verificado con Playwright: con credenciales correctas, "Guardar en Twenty" sigue
completando con éxito (probado dos veces contra el Twenty real — **ambas escrituras de
prueba en `imagenEditada` se revirtieron a vacío después**, mismo procedimiento que en
§9.5); con credenciales incorrectas a propósito, el error ahora es el mensaje de sesión
expirada, no el `SyntaxError` de antes.

**Seguimiento:** el usuario reportó que el `Failed to fetch` seguía pasando **ya
desplegado en Dokploy** (no en local), y solo en "Guardar en Twenty" — el "Save" normal
(JSON, sin archivo) funcionaba bien. Eso apunta a algo específico de subir un archivo
grande en producción (memoria del contenedor, límite de un proxy intermedio), no a
autenticación ni conectividad general. No hay acceso directo al VPS/Dokploy del usuario
para confirmar la causa exacta con logs, así que se atacó el factor de riesgo más
controlable desde el código: el tamaño del archivo — ver §9.9. Si el error persiste tras
ese cambio, el siguiente paso es pedir los logs de la Application en Dokploy justo en el
momento del fallo (para ver si el contenedor se reinicia/OOM-kill o si hay un error de
Traefik).

### 9.9 Export a JPEG (no PNG) para "Guardar en Twenty"

`exportUploadBlob` en `use-canvas.ts` (antes `exportPNGBlob`) exporta con
`format: "jpeg", quality: 0.92` en vez de PNG. El canvas siempre tiene fondo opaco (color
o imagen en cover/contain), así que no hay transparencia que perder. Un PNG 2x de un
diseño con foto de fondo puede pesar 5-10+ MB; el mismo diseño en JPEG calidad 0.92 es
una fracción de eso sin pérdida visible — verificado con el mismo diseño de prueba: 6.5
MB en PNG → 750 KB en JPEG. El botón "Export" normal (descarga manual) no se tocó, sigue
en PNG.

`POST /api/news/:id/publish-image` (`src/server/index.ts`) ya no asume `.png`/
`image/png` al guardar — detecta el mime real del archivo recibido (`file.type`) y usa
`.jpg`/`image/jpeg` salvo que de verdad sea un PNG, así que sigue funcionando igual si
algún día se manda otro formato. Verificado con `curl -D -`: el archivo subido responde
con `Content-Type: image/jpeg` y `Content-Disposition: inline; filename="....jpg"`.

### 9.10 Logging de peticiones y no-cache de `index.html` (diagnóstico en producción)

El `Failed to fetch` seguía apareciendo en producción tras el cambio a JPEG, y los logs
del contenedor que mandó el usuario **solo contenían el arranque** (`API listening...`).
Eso no era información: **el servidor no registraba ninguna petición**, así que era
imposible distinguir "la petición nunca llegó" (red/proxy) de "llegó y falló dentro".

Dos cambios, ambos verificados con un build de producción real (`pnpm run build` +
`pnpm run start`, no solo `tsc`):

1. **Logging** (`src/server/index.ts`):
   - Middleware global que loguea `[MÉTODO ruta] status en Nms` para toda petición, y
     captura/registra cualquier excepción no manejada antes de dejarla propagar (un throw
     que escapa se traduce en una conexión cortada sin respuesta útil — exactamente como
     se ve un `Failed to fetch` desde el navegador).
   - `publish-image` loguea sus tres fases por separado, porque cada una falla de forma
     distinta y antes no había manera de saber en cuál moría: parsear el multipart,
     escribir en el volumen (`/data/uploads` — típico fallo de permisos si el volumen
     montado no es escribible por el usuario no-root, o disco lleno), y la llamada a
     Twenty. Cada fase tiene su `try/catch` con un status HTTP y un mensaje propios.
     Verificado provocando un fallo real (POST con un UUID inválido): el log muestra
     `inicio` → `fichero recibido: N bytes, tipo image/jpeg` → `guardado en disco: ...` →
     `fallo al actualizar Twenty: <error>` → `502 en 233ms`.

2. **`index.html` nunca se cachea** (`src/server/serve.ts`): es el único fichero con
   nombre estable, y es el que apunta a los bundles JS/CSS con hash en el nombre. Si el
   navegador servía una copia cacheada tras un redeploy, el operador seguía ejecutando el
   build **anterior** indefinidamente. Ahora `index.html` va con `Cache-Control: no-cache,
   no-store, must-revalidate` y los assets hasheados de `/assets/` con
   `max-age=31536000, immutable` (pueden cachearse para siempre: un build nuevo genera
   nombres nuevos). Las rutas `/api/*` no se tocan. Verificado con `curl -D -` en los tres
   casos. Sigue siendo correcto tenerlo, pero **no era la causa del bug** — ver §9.11.

> **Hipótesis descartada:** en este punto se creyó que el `"Failed to fetch"` literal
> significaba que el navegador ejecutaba un bundle viejo (porque un commit anterior ya
> había sustituido ese texto por un mensaje en español). Era falso: ese mensaje concreto
> lo produce el navegador *dentro* de `exportUploadBlob`, antes de llegar al código con el
> `try/catch` traducido. La causa real está en §9.11; el logging de este apartado es lo
> que permitió encontrarla.

### 9.11 CAUSA RAÍZ del `Failed to fetch`: la CSP bloqueaba `fetch()` sobre `data:` URL

**El bug real, confirmado en producción y reproducido en local bajo la CSP.**

El logging de §9.10 fue decisivo: en los logs del contenedor durante un fallo aparecían
todas las peticiones normales (`GET /api/news/...`, `/api/designs`, etc.) pero **ni una
sola línea `[POST /api/news/.../publish-image]`**. La petición no es que fallara en el
servidor: es que **nunca llegaba a salir del navegador**.

El motivo estaba en cómo se exportaba la imagen (`use-canvas.ts`):

```ts
const dataURL = canvas.toDataURL({ format: "jpeg", ... });
const res = await fetch(dataURL);   // ← aquí
return res.blob();
```

`fetch()` sobre un `data:` URL cuenta como una conexión a efectos de CSP, y la política
de la Fase 3 (§10.3) solo permite `connect-src 'self' ws: wss:`. El navegador lo bloquea
y `fetch` rechaza con `TypeError: Failed to fetch` — **exactamente el texto que veía el
usuario**, generado por el navegador, no por nuestro código. Por eso el `try/catch`
añadido en §9.8 no lo capturaba con un mensaje mejor: ese blindaje envuelve el `fetch` de
`publishToTwenty`, pero el que fallaba era el de `exportUploadBlob`, que corre *antes* y
cuyo error lo recoge el `catch` genérico del toolbar, que muestra `e.message` tal cual.

Confirmado con Playwright contra el build de producción (ver más abajo):

```
Connecting to 'data:text/plain;base64,...' violates the following Content Security Policy
directive: "connect-src 'self' ws: wss:". The action has been blocked.
```

**Por qué no se detectó antes, pese a probarlo varias veces con Playwright:** todas las
verificaciones anteriores se hicieron contra `pnpm run dev` (Vite en `:5173`), y **en dev
el HTML lo sirve Vite sin nuestra cabecera CSP** — algo que este propio documento ya
avisaba en §10.3 sin extraer la consecuencia. La CSP solo existe cuando el HTML lo sirve
Hono desde `dist/`. **Regla para adelante: cualquier cosa que pueda depender de la CSP
(fetch, workers, blobs, estilos/scripts inline) hay que probarla contra
`pnpm run build && pnpm run start` en `:8787`, no contra `:5173`.**

**Arreglo:** se eliminó por completo el round-trip por `data:` URL. `exportBlob` usa el
`canvas.toBlob({ format, quality, multiplier })` nativo de Fabric v6, que va directo del
canvas a un `Blob` sin pasar por base64 ni por `fetch` — así no interviene la CSP en
absoluto (no hace falta relajarla) y además se ahorra tener en memoria una copia base64
de la imagen 2x entera, que en un diseño con foto son varios MB de string encima del
bitmap. `exportPNG` (el botón de descarga manual) se pasó también a `Blob` +
`URL.createObjectURL` por el mismo motivo, con `revokeObjectURL` diferido.

Verificado contra el build de producción real (`pnpm run build` + `pnpm run start`,
`:8787`, con la CSP activa): `fetch('data:...')` sigue bloqueado (confirma el
diagnóstico), `canvas.toBlob` funciona, y el botón "Guardar en Twenty" completa de punta
a punta — 1 petición `publish-image` enviada, respuesta `200`, sin banner de error, sin
errores de consola más allá del bloqueo de `data:` provocado a propósito para la prueba.
Escritura de prueba en `imagenEditada` revertida a vacío después, como siempre.

### 9.12 Fondo movible + dos bugs de serialización que salieron a la luz

Petición del usuario: la imagen de origen entraba como fondo **fijo e inamovible**, y si
no encajaba bien no había forma de recolocarla desde el editor (había que cambiarla en
Twenty). Ahora el fondo se puede **arrastrar y redimensionar** como cualquier otro objeto.

**`src/client/lib/background.ts` (nuevo)** — toda la lógica de identificar y configurar la
capa de fondo, que antes estaba dispersa en búsquedas sueltas de `_isBgImage`:

- `makeBackgroundInteractive(img)`: `selectable`/`evented`/`hasControls` a `true`. La
  **rotación se deja bloqueada** a propósito (`lockRotation`, y se oculta el control `mtr`
  con `setControlVisible`, que es por instancia — mutar `img.controls` afectaría a todos
  los objetos porque el objeto de controles se comparte): para encuadrar un fondo, rotar
  casi siempre es un accidente. Los botones **Cover/Contain** del sidebar siguen
  funcionando y hacen de "reset" del encuadre si el operador se lía.
- `findBackgroundImage(canvas)`: busca por `_isBgImage` y, si no lo encuentra, cae al
  primer `FabricImage` que no sea el logo y lo re-marca (migración de diseños antiguos).

**Bug 1 — fondos duplicados acumulándose.** Fabric **solo serializa las propiedades que
conoce**: `toObject()` incluye `propertiesToInclude.concat(FabricObject.customProperties,
this.constructor.customProperties)`, y `customProperties` es `[]` por defecto. Es decir,
`_isBgImage`/`_bgFit` **se perdían al guardar**. Al reabrir un diseño, el refresco de la
imagen (§9.4) buscaba el fondo anterior para reemplazarlo, no lo encontraba, y **añadía
uno nuevo encima del viejo** — un fondo más por cada apertura. También rompía los botones
Cover/Contain en diseños restaurados. Arreglado registrando
`fabric.FabricImage.customProperties = ["_isBgImage", "_bgFit"]` en `background.ts`
(verificado leyendo el `canvas_json` guardado de vuelta desde la API: la marca ya viaja).

**Bug 2 — el refresco automático borraba el encuadre manual.** Como la imagen se re-pide a
Twenty en *cada* apertura (§9.4), volver a aplicar el `cover` sin más deshacía cualquier
recolocación guardada, dejando la nueva función inútil para borradores. Ahora
`applyBackgroundToCanvas` acepta `{ preserveFraming: true }` (lo pasa solo el refresco de
`page-canvas.tsx`, no una subida manual desde el sidebar) y **conserva
`left/top/scaleX/scaleY` del fondo anterior cuando la imagen entrante tiene el mismo
tamaño natural** — misma foto re-descargada, o un cambio donde la transformación anterior
sigue teniendo sentido geométrico. Si las dimensiones cambian, es otra foto y se aplica un
encaje limpio.

Los diseños guardados **antes** de este cambio tienen `selectable: false` grabado en su
JSON (esa sí es una propiedad estándar y se serializaba), así que `page-canvas.tsx`
normaliza el fondo con `makeBackgroundInteractive` justo después de `loadFromJSON` — si no,
los borradores antiguos seguirían con el fondo bloqueado para siempre.

**Verificado contra el build de producción** (`:8787`, con CSP real — ver la regla de
§10.3), no contra dev: arrastre **con ratón real** sobre el canvas → el fondo se mueve y
queda seleccionado; Guardar → el `canvas_json` persistido contiene la marca y la posición
nueva; recargar → **un solo fondo** (no duplicados), posición conservada, sigue
seleccionable y al fondo del stack (índice 0, debajo de texto y logo); pulsar **Cover** →
vuelve al encuadre limpio. Sin errores de consola en ningún paso.

### 9.13 Solidez del editor: texto y área de trabajo

Reporte del usuario: «la edición del texto es pésima — el recuadro de contorno se
descuadra y no encaja con el tamaño real, hay palabras que se tapan solas, y a veces no
se edita el texto al modificarlo desde el panel derecho». Eran **tres bugs distintos**,
cada uno con su causa; ninguno era cosmético.

#### Bug A — el panel derecho mutaba un objeto fantasma

`updateSelectedObject` guardaba en el estado una **copia** del objeto seleccionado tras
cada cambio (primero un spread `{...obj}`, luego un clon que preservaba el prototipo),
solo para darle a Preact una referencia nueva y que no se saltara el re-render. Esa copia
está **desconectada del canvas**: a partir del segundo cambio, el panel mutaba un objeto
que ya no era el del lienzo. Por eso «a veces» no se editaba — en realidad *siempre*
fallaba salvo el primer cambio tras seleccionar algo.

Ahora el estado guarda el **objeto real** y hay un contador `selectionVersion` que se
incrementa en cada mutación; eso es lo que dispara el re-render, y el panel siempre lee
valores vivos. Verificado: tres cambios seguidos de `fontSize` (60 → 72 → 90) desde el
panel se aplican los tres al objeto del canvas.

#### Bug B — el texto se medía con una fuente que aún no había cargado

El texto en canvas **no dispara la descarga de webfonts**: el navegador solo pide un
`@font-face` cuando algo *del documento* lo necesita, y un `fillText()` sobre un `<canvas>`
no cuenta. Así que Fabric medía con la fuente de reserva, **cacheaba** esos anchos de
carácter y maquetaba con ellos, mientras que lo que se acababa pintando era la fuente
real. De ahí los tres síntomas a la vez: recuadro y tiradores que no encajan con las
letras, palabras encimadas (el `Textbox` partía las líneas con anchos equivocados) y texto
que reflowea solo un instante después de cargar.

Es un problema que la propia documentación de Fabric describe, con su solución: cuando la
fuente esté disponible de verdad, limpiar su caché de anchos y llamar a `initDimensions()`.
Eso es `src/client/lib/fonts.ts` (nuevo): `syncCanvasFonts(canvas)` recoge las
combinaciones (familia, peso) realmente usadas — **incluidos los estilos por carácter**,
que es donde vive la negrita por selección —, fuerza su carga con `document.fonts.load()`,
limpia `fabric.cache.clearFontCache()` y re-mide todo el texto. Se llama al cargar una
página, al restaurar del historial, al aplicar una plantilla, al añadir texto y al cambiar
familia o peso.

**Es una regresión introducida en la Fase 1**: el template original usaba `WebFont.load`,
que tenía callback de "ya están listas"; al sustituirlo por `@font-face` autoalojado nunca
se añadió el paso de re-medir.

Verificado de forma objetiva: forzar una re-medición cuando las fuentes están garantizadas
devuelve **exactamente las mismas dimensiones** que ya tenía el objeto (`idéntico: true`),
lo que prueba que la maquetación ya está hecha con las métricas reales. La caja de
selección difiere del objeto en 1px, que es el grosor del propio borde.

#### Bug C — los tiradores del fondo caían fuera del elemento canvas

El elemento `<canvas>` medía exactamente lo que la página, así que cualquier objeto que
sobresaliera — sobre todo el fondo, que se escala a *cover* y por definición es más grande
que la página — tenía sus tiradores fuera del elemento, donde no se pueden ni dibujar ni
pulsar. Redimensionar el fondo era imposible.

`src/client/lib/workspace.ts` (nuevo) introduce un **margen de trabajo** alrededor de la
página (`WORKSPACE_PADDING = 320`): el canvas es mayor que la página, el
`viewportTransform` desplaza el origen para que la coordenada (0,0) siga siendo la esquina
de la página, y un `clipPath` recorta el pintado a la página — Fabric dibuja los controles
**después** de aplicar el recorte (`controlsAboveOverlay: true`), así que los tiradores
siguen visibles y utilizables en el margen. El `clipPath` lleva `excludeFromExport: true`
para no ensuciar el `canvas_json` guardado: es una propiedad del visor, no del diseño.

- **La exportación no cambia**: `pageExportCrop()` recorta la salida exactamente a la
  página. Verificado: el PNG/JPEG exportado sigue midiendo 2160×2160 para una página de
  1080×1080, con margen y todo.
- `page-canvas.tsx` dibuja la "página" como una tarjeta blanca con sombra **detrás** del
  canvas (que es transparente fuera del recorte), y el contenedor ya no lleva
  `overflow-hidden`, que volvería a cortar justo lo que este cambio expone.
- `canvas-area.tsx` calcula el encaje/zoom contra el tamaño del área de trabajo, no de la
  página.

**Límite conocido y por qué 320.** Una foto que cubre una página cuadrada sobresale
`(aspecto − 1) / 2` del ancho por lado: ~270px con una foto 3:2, ~420px con una 16:9.
Cubrir el peor caso exigiría un canvas de casi el triple del área de la página, y cada
píxel es memoria real (×4 bytes, ×devicePixelRatio², ×número de páginas). 320 cubre los
casos habituales; para fotos más panorámicas los tiradores laterales pueden quedar fuera,
y por eso el panel derecho tiene ahora una sección **Background** (aparece al seleccionar
el fondo) con un **deslizador de escala** — que escala respecto al centro de la página, no
al origen del objeto — y botones Cover/Contain para resetear el encuadre. Arrastrar
siempre funciona, independientemente de los tiradores.

Todo lo anterior verificado contra el **build de producción** (`:8787`, con CSP real —
§10.3), incluyendo que "Guardar en Twenty" sigue funcionando de punta a punta y que no
aparece ningún error de consola. Escritura de prueba en `imagenEditada` revertida.

### 9.14 Efectos de legibilidad del texto sobre la foto

Petición del usuario: poder difuminar o similar la imagen «para que sea más fácil poner un
texto legible encima». Es el problema clásico de texto sobre foto, y en diseño editorial se
resuelve con tres herramientas que aquí están todas (`src/client/lib/effects.ts`, nuevo;
UI en la sección **Bg** del sidebar izquierdo, bajo "Text legibility"):

- **Blur** — filtro `fabric.filters.Blur` sobre la imagen de fondo. Útil cuando la foto
  tiene mucho detalle y el texto se pierde entre él.
- **Darken** — filtro `fabric.filters.Brightness`, limitado a valores negativos: aquí solo
  interesa oscurecer, para ganar contraste.
- **Shade (velo/"scrim")** — una capa aparte sobre la foto, en cuatro modos: `Off`, `All`
  (velo uniforme), `Down` (degradado transparente arriba → oscuro abajo, para texto en la
  parte baja) y `Up` (el mismo, invertido). El degradado es lo que suelen usar los
  layouts editoriales y de redes: da contraste justo donde va el texto sin apagar la foto
  entera.

Notas de implementación:

- El **velo es un `fabric.Rect` gestionado**, no una propiedad de la imagen: se inserta
  **justo encima del fondo y debajo de todo lo demás** (`moveObjectTo(bgIndex + 1)`), y no
  es seleccionable ni recibe eventos — es un telón de fondo, y que se tragara los clics
  destinados al texto sería insufrible. Lleva `_isScrim`/`_scrimKind` registrados en
  `fabric.Rect.customProperties`, por la misma razón que el marcador del fondo (§9.12): sin
  eso Fabric los descarta al guardar y al recargar el velo volvería como un rectángulo
  negro anónimo que nadie sabe identificar ni quitar.
- La opacidad vive **dentro del color** (`rgba(...)`, y en los tramos del degradado), no en
  `opacity` del objeto, para que haya un único sitio que controle la intensidad.
- Los sliders confirman en **`change`** (al soltar), no en `input`: cada paso de blur
  re-filtra el bitmap a tamaño completo y hacerlo en cada píxel de arrastre va a tirones.
- **`applyFilters()` lee píxeles**, así que solo funciona si el canvas no está
  *tainted* — se cumple porque todas las imágenes son del mismo origen (el proxy
  `/api/news/:id/image` existe precisamente para eso, §9.3, y las subidas se sirven desde
  nuestro propio origen). Verificado explícitamente: con blur y oscurecido aplicados, la
  exportación sigue funcionando y da 2160×2160.

**Bug encontrado y arreglado durante la verificación:** los filtros se perdían al recargar.
Mismo patrón que el encuadre en §9.12 — el refresco automático desde Twenty sustituye el
objeto de imagen y el nuevo venía sin filtros. `applyBackgroundToCanvas` ahora también
traslada `filters` al reemplazo cuando `preserveFraming` está activo (el refresco
automático), porque el ajuste de legibilidad es trabajo del operador y perderlo en silencio
en cada apertura es exactamente el fallo que ya se corrigió para la posición.

Verificado contra el **build de producción**: blur y oscurecido se aplican como filtros
sobre el fondo, el velo se inserta en el orden correcto (`bg → scrim → texto → logo`), la
exportación no se rompe (2160×2160), y tras guardar y recargar sobreviven los tres ajustes.
Sin errores de consola.

### 9.15 Contorno del texto

La otra mitad de la legibilidad (§9.14 cubre el lado de la foto): un contorno de color
contrastado mantiene el texto legible sobre una imagen recargada **sin apagar la foto
entera**. Control en el panel derecho, sección Text: selector de color + hex y un slider de
grosor (0 = apagado).

No hace falta nada a medida en el modelo de datos: `stroke`, `strokeWidth`, `paintFirst`,
`strokeLineJoin` y `strokeUniform` son propiedades estándar de Fabric y se serializan
solas. Lo que sí importa es **cómo** se aplican, y por eso hay un helper `applyOutline` en
`right-sidebar.tsx` en vez de un `updateSelectedObject({ stroke })` pelado:

- **`paintFirst: "stroke"`** — por defecto Fabric pinta el relleno y **luego** el trazo
  encima, así que la mitad del grosor del contorno se come el interior del glifo y las
  letras salen más finas y embarradas cuanto más grueso es el contorno. Pintando el trazo
  primero, el relleno tapa su mitad interior, que es lo que hace que un contorno se lea
  limpio.
- **`strokeLineJoin: "round"`** — con el `miter` por defecto salen picos largos en las
  esquinas afiladas de letras como A, V o W en cuanto el contorno engorda.
- **`strokeUniform: true`** — mantiene el grosor constante si se escala la caja de texto,
  en vez de estirarse con ella.

Dos detalles de UI que evitan estados confusos:

- Fabric arranca con `strokeWidth: 1` y `stroke: null`, así que el grosor por sí solo no
  dice si hay contorno: el panel comprueba **también el color**, o mostraría "1px" en un
  texto que no tiene ninguno.
- Elegir un color con el contorno apagado lo enciende con un grosor proporcional al cuerpo
  de la letra (`max(2, fontSize * 0.06)`), para que el selector de color haga algo visible
  en vez de nada. Bajar el grosor a 0 limpia también el color, para que "apagado" sea
  apagado de verdad y no un trazo de grosor cero acechando en el objeto.

Verificado contra el **build de producción**: el panel reporta "off" en texto sin contorno
(no el `1px` de Fabric); elegir negro lo activa a 3px sobre un cuerpo de 48 con
`paintFirst/lineJoin/strokeUniform` correctos; el slider ajusta el grosor; la exportación
sigue dando 2160×2160; sobrevive a guardar y recargar; y volver a 0 deja `stroke: null`.
Sin errores de consola.

### 9.16 `loadFromJSON` borra el recorte del lienzo (bug del Ctrl+Z)

Reporte del usuario: al hacer **Ctrl+Z** «se quita el lienzo y se queda la parte del fondo
que pusiste como añadido para trabajar». Es decir, tras deshacer, el diseño pasaba a
pintarse sobre **toda** el área de trabajo, margen incluido, y el borde de la página
desaparecía.

**Causa.** `Canvas.loadFromJSON` termina con `this.set(enlivenedMap)`, y ese mapa lleva
`clipPath` tomado directamente del JSON parseado. Nuestro `clipPath` es
`excludeFromExport: true` a propósito (§9.13 bug C: es una propiedad del visor, no del
diseño, y no debe ensuciar el `canvas_json` guardado), así que **nunca está en ese JSON** y
la asignación lo deja en `undefined`. Sin recorte, todo se pinta hasta los bordes del
elemento canvas, que es más grande que la página.

Deshacer restaura un snapshot precisamente con `loadFromJSON`, de ahí que el síntoma
saltara con Ctrl+Z. Pero **afectaba a tres rutas**, no solo a esa:

1. `restoreFromHistory` — undo/redo (lo que se reportó).
2. `loadTemplate` — aplicar una plantilla.
3. `page-canvas.tsx` — abrir un diseño **ya guardado**, porque ahí
   `applyWorkspaceGeometry` corre *antes* de `loadFromJSON`. O sea, el recorte también se
   perdía al abrir cualquier borrador con contenido; simplemente aún no se había notado.

**Arreglo.** El recorte se extrajo a `applyWorkspaceClip(canvas, w, h)` en
`lib/workspace.ts`, con la advertencia escrita en su docstring, y se re-aplica en las tres
rutas justo después de que `loadFromJSON` resuelva. `applyWorkspaceGeometry` ahora lo llama
también, así que no hay dos definiciones del rectángulo.

Verificado contra el **build de producción** con teclas reales: recién abierto, tras añadir
un objeto, tras **Ctrl+Z**, tras **Ctrl+Shift+Z** y tras guardar y recargar, el `clipPath`
sigue siendo 1080×1080 `absolutePositioned` y el `viewportTransform` intacto; el undo hace
su trabajo (4 → 3 objetos) y el redo lo devuelve. Captura confirmando que la página vuelve
a verse recortada y con su borde. Sin errores de consola.

### 9.17 Tema oscuro

Toda la interfaz pasa a oscuro. El editor pasaba el día con una foto a pantalla completa
en el centro rodeada de blanco, que es justo el contexto donde un chrome claro cansa y
falsea la percepción del color de la imagen.

**Jerarquía de tres superficies** (definida en `@theme`, `src/client/styles.css`), que es
lo que impide que un tema oscuro se lea como una plancha plana:

| token | valor | uso |
|---|---|---|
| `surface` | `#0b0b0d` | app y área de trabajo — lo más oscuro, para que el diseño sea lo más luminoso de la pantalla y el ojo vaya ahí |
| `surface-secondary` | `#18181b` | paneles: sidebars, toolbar, barra de páginas |
| `surface-card` | `#27272a` | inputs, tarjetas y desplegables que van **encima** de un panel |

Ese tercer nivel es imprescindible: en el tema claro el panel y sus controles eran ambos
blancos y solo los separaba un borde; en oscuro eso desaparece, así que los controles se
suben un escalón (`bg-zinc-800` sobre paneles `bg-zinc-900`).

Detalles que no son un simple "invertir colores":

- **`color-scheme: dark`** en `body`, más un `<meta name="color-scheme">` y un
  `background` inline en `index.html`. Lo primero hace que el navegador pinte widgets
  nativos (controles de formulario, scrollbars, el popup del selector de color) en su
  variante oscura; lo segundo evita el destello blanco del primer frame, antes de que la
  hoja de estilos se aplique.
- **La sombra de la página** se rehizo: una sombra oscura no se ve sobre un fondo oscuro,
  así que la página se separa del área de trabajo con un borde de luz tenue
  (`rgba(255,255,255,0.10)`) y una sombra más profunda.
- **El chevron del `<select>`** es un SVG embebido en la CSS con el color en la URL; había
  que aclararlo a mano o desaparecía.
- **Superficies de error** (`bg-red-50/border-red-200/text-red-700`) pasan a tintado
  oscuro (`bg-red-950/border-red-900/text-red-300`) en vez de un lavado claro.

**Lo que a propósito NO se oscurece**, porque es contenido del diseño y no chrome:

- La **tarjeta de la página** en `page-canvas.tsx` (`bg-white`): representa la superficie
  del lienzo y debe reflejar el `backgroundColor` del diseño, no el tema de la app.
- Las **muestras de color y los degradados** del panel Bg: son opciones que el operador
  aplica a la obra; tienen que enseñar su color real.

La conversión (253 clases) se hizo con un mapeo en una sola pasada — importante para que
un valor no se reescriba dos veces (p. ej. `600 → 300` y luego ese `300 → 200`) — y se
verificó recorriendo el DOM ya renderizado en busca de superficies claras: los únicos
resultados son los dos casos intencionados de arriba. Capturas del editor y de la galería
revisadas, sin errores de consola.

### 9.18 El blur borraba parte de la foto: el límite de textura de Fabric

Reporte del usuario, con captura: al aplicar blur, la franja derecha de la imagen
desaparecía y quedaba un bloque plano. No era un problema de encuadre — la foto llegaba
recortada al lienzo.

**Causa.** Fabric renderiza los filtros en un lienzo WebGL de **`config.textureSize`
(4096 px) por lado**, creado una sola vez, y fija el viewport al tamaño del bitmap de
origen. El driver recorta ese viewport al tamaño real del buffer, así que **todo lo que
pase de 4096 px vuelve completamente transparente**, en silencio y sin ningún error. Una
foto de cámara de 5184×3456 (18 MP, lo normal en lo que llega desde Twenty) pierde así el
21% derecho en cuanto se enciende el blur o el oscurecido — que es exactamente la
proporción de la captura del usuario.

Medido directamente sobre el bitmap filtrado, con imágenes sintéticas de varios tamaños:

| origen | primera columna vacía | cubierto |
|---|---|---|
| 3000×2000 | — | 100% |
| 4500×3000 | 4096 | 91% |
| 5184×3456 | 4096 | 79% |
| 2000×4600 | fila 4096 | recorta por abajo |

**Arreglo: reducir el bitmap de origen a 4096 px de lado**
(`downscaleOversizedSource` en [`lib/background.ts`](../src/client/lib/background.ts)). Se
descartó subir `textureSize` (el lienzo WebGL es `textureSize²`: pasarlo a 8192 son 268 MB
de VRAM, y aun así no garantiza nada — el máximo depende de la GPU) y también desactivar
`enableGLFiltering` (el blur en 2D son ~30 muestras por píxel y dos pasadas en JS: sobre 18
MP es inusable). Reducir es además lo correcto por sí solo: la página mide como mucho
1920 px y se exporta a 2×, así que un bitmap de 5000 px ya se estaba submuestreando al
pintar — solo costaba memoria y tiempo de filtrado. El tope se deriva de
`fabric.config.textureSize` en lugar de escribirse a mano, para que los dos no se separen.

Tres detalles que costaron una vuelta cada uno:

- **La escala se convierte, no se resetea.** Cambiar el bitmap encogería el objeto en la
  página, así que se multiplica `scaleX/scaleY` por lo que perdió el bitmap. La
  compensación se mide sobre **`img.width` (el objeto), no sobre el elemento**: un diseño
  restaurado desde JSON vuelve con el `width` *serializado* (ya reducido, si se guardó tras
  este cambio) pero con el elemento a resolución completa, así que medir el elemento
  duplicaba la cuenta y agrandaba el fondo un 26% en cada recarga.
- **Se reduce `_originalElement`, no `getElement()`.** Este último devuelve el bitmap *ya
  filtrado* cuando hay efectos activos — que al recargar es precisamente el truncado.
  Reducir ese dejaba la franja que falta grabada para siempre en vez de curarla (se veía
  como un hueco que además se movía al cambiar la intensidad del blur, porque el
  desenfoque arrastraba el borde).
- **`getSrc()` se sobrescribe en el prototipo.** Fabric serializa una imagen llamando a
  `getSrc()`, que **incrusta el bitmap entero como data URL en base64 en cuanto el elemento
  de respaldo es un canvas** — y reducir la imagen lo convierte justo en eso. Sin esto,
  guardar escribía megabytes de base64 en `canvas_json` en lugar de una URL. Solo actúa
  sobre imágenes cuyo elemento hemos sustituido (marcadas con `_srcUrl`); el resto conserva
  el comportamiento de Fabric. Verificado: el `canvas_json` guardado son 774 bytes, sin
  `data:image`.

Se aplica en las **cuatro** entradas de una imagen al lienzo, no solo en la subida:
`applyBackgroundToCanvas` (subida manual y refresco desde Twenty) y las tres rutas que
reconstruyen el fondo desde su `src` guardado — `page-canvas.tsx`, `restoreFromHistory` y
`loadTemplate`. Faltando cualquiera de ellas, el recorte reaparece al recargar o al
deshacer, que es como se detectó (`normalizeBackgroundSource` es el envoltorio para esas
tres, igual que `applyWorkspaceClip` en §9.16 — mismo patrón, misma causa de fondo:
`loadFromJSON` devuelve el lienzo a su estado *serializado*, no al estado en memoria).

Verificado contra el **build de producción** (`:8787`, con CSP real — §10.3) con una foto
sintética de 5184×3456: se reduce a 4096×2731 y se muestra a 1620×1080 en (-270, 0), que es
el *cover* exacto de una foto 3:2 en una página cuadrada; con blur al 25% **no queda ni una
columna ni una fila transparente**; sobrevive a guardar, recargar, añadir una forma,
**Ctrl+Z** y volver a mover el blur al 35%, siempre con un único fondo y la misma geometría;
la exportación sigue dando 2160×2160. En el camino real de Twenty (imagen de 1200×819, por
debajo del tope) no cambia nada: no se reduce, y el reencuadre manual y el blur siguen
sobreviviendo al refresco automático al reabrir. Sin errores de consola en ningún paso.

### 9.19 Multi-objeto: `News` + `Events`

El editor ya no sirve a un solo objeto de Twenty. Se añadió **`Events`** con exactamente la
misma mecánica: campo Files **Imagen** como foto de origen y campo Links **Imagen Editada**
como destino del resultado. Lo único que cambia entre objetos son los nombres de la API de
GraphQL y de dónde sale el título por defecto (y, desde §9.26, qué campos extra se piden y
cómo se leen), y eso vive en una sola tabla
(`OBJECTS` en [`src/server/twenty.ts`](../src/server/fuentes/twenty.ts)); todo lo demás — rutas,
cliente, base de datos — es genérico y solo pasa el tipo por parámetro. Añadir un tercer
objeto es una entrada más en esa tabla y una en la lista del cliente
([`src/client/lib/twenty.ts`](../src/client/lib/twenty.ts)).

**Nombres reales, confirmados por introspección contra la instancia (no supuestos):**

| | `News` | `Events` |
|---|---|---|
| tipo en el editor | `news` | `event` |
| query singular | `news` | **`eventCustom`** |
| mutación | `updateNews` | **`updateEventCustom`** |
| título por defecto | `title` (RichText → `.markdown`) | **`name`** (String) |
| imagen de origen | `imagen` (Files) | `imagen` (Files) |
| destino | `imagenEditada` (Links) | `imagenEditada` (Links) |

Los dos sobresaltos están en la columna de `Events`: Twenty expone el objeto personalizado
con el sufijo **`Custom`** porque `Event` choca con un nombre del núcleo (`event` a secas
**no existe** en el esquema), y su título es un `String` plano, no un RichText. Ambos son
justo el tipo de cosa que no se puede adivinar: se introspeccionó el esquema en vivo.

**Cómo viaja el tipo, de punta a punta:**

- **URL de entrada**: `?objectType=news|event` junto a `?recordId=`
  ([`use-router.ts`](../src/client/hooks/use-router.ts)). **Es opcional y por defecto vale
  `news`**, para que los enlaces que ya existen en las fichas de noticias sigan
  funcionando sin tocarlos.
- **Base de datos**: columna nueva `designs.twenty_object_type`, y el índice único pasa de
  `(twenty_record_id)` a **`(COALESCE(twenty_object_type,'news'), twenty_record_id)`** — la
  identidad de un borrador es el par (objeto, registro), no el id suelto. Así el
  *find-or-create* sigue retomando siempre el mismo borrador por registro.
- **Rutas**: `/api/twenty/:type/:id`, `/api/twenty/:type/:id/image`,
  `/api/twenty/:type/:id/publish-image` y `POST /api/designs/from-twenty/:type/:recordId`.
  Un `:type` desconocido responde `400`, no un fallo confuso más adentro.
- **"Guardar en Twenty"** lee el tipo **del diseño** (`twenty_object_type`), no de la URL:
  el operador puede haber llegado al borrador desde la galería y no desde el enlace.

**Dos migraciones que `schema.sql` NO puede hacer solo**, y por eso viven en
[`db.ts`](../src/server/db.ts): el fichero es idempotente (`CREATE ... IF NOT EXISTS`), lo que
sirve para crear la base desde cero pero no para *cambiar* algo ya existente — una columna
nueva no aparece en una tabla ya creada, y un índice que cambia de definición **se ignora en
silencio** porque su nombre ya está ocupado. Al arrancar se añade la columna si falta y se
rehace el índice si su SQL todavía no menciona la columna nueva (se detecta por su
definición, no por un número de versión).

**Compatibilidad con lo ya guardado.** Se conservan `GET /api/news/:id` y
`GET /api/news/:id/image` como alias de `type=news`, y no por cortesía: la URL del proxy
queda grabada como `src` del fondo **dentro del `canvas_json`** de cada borrador ya
guardado, así que quitarla dejaría esos diseños sin fondo al abrirlos. Los diseños
anteriores tampoco tienen tipo (`NULL`), de ahí el `COALESCE` tanto en el índice como en la
consulta del *find-or-create*.

**Verificado contra el build de producción** (`:8788`, con CSP real — §10.3) y contra el
Twenty real, no solo `tsc`: la migración sobre una base creada con el **esquema antiguo** y
un borrador de noticia dentro (columna añadida, índice rehecho, fila intacta); ese borrador
antiguo se retoma —no se duplica— y abre su fondo por el alias heredado, sin ningún 4xx ni
error de consola; un evento abre desde `?recordId=…&objectType=event` con su foto y su
`name` como titular; "Guardar en Twenty" escribe en `imagenEditada` del **evento**
(confirmado leyéndolo de vuelta por GraphQL) y el borrador se retoma igual al reabrir; un
`:type` inventado da `400` en las cuatro rutas. Las escrituras de prueba en `imagenEditada`
(un evento y una noticia) se revirtieron a vacío después, como siempre.

### 9.20 Emojis en el texto

Los emojis ya entraban y se pintaban (Fabric v6 usa `Intl.Segmenter`, así que una secuencia
ZWJ como 👨‍👩‍👧 cuenta como **un** grafema y no se parte al medir ni al mover el cursor).
Lo que faltaba era que el resultado **no dependiera de la máquina del operador**: sin fuente
propia, el navegador cae a la del sistema y cada uno pinta un juego distinto — y Windows no
trae banderas de país, así que `🇪🇸` salía como las letras **"ES"** (reproducido y capturado
antes del cambio).

**Fuente autoalojada.** `public/fonts/Noto-Color-Emoji/{0..9}.woff2` (COLRv1, ~2 MB en
total) + sus `@font-face` en [`fonts.css`](../src/client/fonts.css), **troceados por
`unicode-range`** igual que los sirve Google Fonts: el navegador solo descarga el trozo del
emoji que se use. No se declara ninguna familia del sistema como respaldo — el objetivo es
justamente que el diseño se vea igual en cualquier equipo.

**Un solo punto de enganche en Fabric.** `_getFontDeclaration` es donde Fabric construye la
cadena `ctx.font`, y **usa la misma para medir y para pintar**; añadir ahí la familia de
emoji (`installEmojiFontFallback` en [`lib/fonts.ts`](../src/client/lib/fonts.ts), llamado una
vez desde `main.tsx`) mantiene las dos en sintonía y deja intacto el `fontFamily` del
objeto — que es lo que alimenta el desplegable de fuentes y lo que se serializa en
`canvas_json`. Tocar `fontFamily` habría contaminado ambos.

**Y hay que re-medir, como con cualquier otra webfont** (§9.13 bug B): la fuente de emoji
solo se pide cuando ya hay un emoji en el lienzo, así que el primero que se escribe se mide
contra un glifo de reserva y la línea se parte con el ancho equivocado. `syncCanvasFonts`
la carga (pasándole el texto, para que `unicode-range` acote la descarga) y limpia la caché
de anchos; un listener de `text:changed` cubre el caso de escribirlo **en mitad de la
edición**, que es el único momento en que una fuente llega a mitad de faena.

**Selector de emojis** ([`emoji-picker.tsx`](../src/client/components/emoji-picker.tsx), en el
panel derecho, sección Text): lista curada por categorías, no el catálogo Unicode entero —
esto es para titulares, no un teclado de chat. Inserta **en el cursor** si el cuadro está en
edición (y si no, al final). Dos detalles que lo hacen usable:

- `onMouseDown` con `preventDefault` en el botón y en el desplegable: sin eso el foco se va
  del cuadro de texto, Fabric cierra la edición y el emoji acabaría al final en vez de
  donde está el cursor.
- El cursor avanza contando **grafemas**, no la longitud de la cadena: un emoji son varias
  unidades de código y `insertChars` deja el cursor en medio si se usa `.length` (el propio
  manejador de *drop* de Fabric tiene ese fallo).
- Las muestras del selector se pintan con la **misma** fuente que el lienzo, o en Windows
  una bandera se vería ahí como las letras del país y no como lo que va a salir. Abrir el
  selector sí descarga todos los trozos (los emojis de la lista caen en subconjuntos
  distintos); es una vez por navegador y quedan cacheados un año (§9.10).

Verificado contra el **build de producción** (`:8788`, CSP real — §10.3): sin emojis en el
lienzo **no se descarga ni un byte** de la fuente; al escribir `🇪🇸` sale la bandera (antes,
"ES"); el selector inserta en el cursor sin sacar el texto de edición; sobrevive a guardar y
recargar; y la exportación sigue dando 2160×2160 con los emojis pintados. Sin errores de
consola.

### 9.21 Formato por rango de caracteres

Petición del usuario: «si tengo un texto "Este comentario es de prueba." poder poner la
palabra *prueba* de otro color o algo por el estilo. Actualmente pilla todo el texto
cualquier formato que aplique». Hasta ahora la **negrita** era la única excepción (§4): el
resto de controles del panel derecho se aplicaban siempre al cuadro entero.

Ahora respetan la selección **color, tamaño, tipografía, cursiva, subrayado y contorno**.
Siguen siendo del cuadro entero **alineación, interlineado, espaciado y opacidad**, y no por
decisión de diseño sino porque Fabric no puede guardarlas por carácter (ver abajo).

**Dónde vive.** [`src/client/lib/text-styles.ts`](../src/client/lib/text-styles.ts) (nuevo)
concentra el conocimiento de Fabric; `applyTextStyle` en
[`use-canvas.ts`](../src/client/hooks/use-canvas.ts) es **el único punto** por el que pasa el
formato de texto, y el panel solo decide qué propiedad manda. `toggleBold` se reescribió
encima de él: lo único que le queda propio es decidir hacia qué lado alternar.

#### Lo que decide el diseño (leído en el código de Fabric 6.9.1, no supuesto)

1. **Qué se puede guardar por carácter lo dicta `styleProperties`**
   (`shapes/Text/constants.ts`): `fontSize`, `fontWeight`, `fontFamily`, `fontStyle`,
   `underline`, `overline`, `linethrough`, `stroke`, `strokeWidth`, `fill`, `deltaY`,
   `textBackgroundColor`, `textDecorationThickness`. Lo que no está en esa lista se guarda
   y **se ignora en silencio** al pintar. La trampa está en el contorno: `paintFirst`,
   `strokeLineJoin` y `strokeUniform` parecen propiedades de texto pero son solo de objeto,
   así que `splitTextStyleProps` manda `stroke`/`strokeWidth` al rango y esos tres al
   objeto (inocuo: el paso de trazo se salta los caracteres que no tienen). La lista se
   **deriva** de `fabric.FabricText._styleProperties` en vez de copiarse, por el mismo
   criterio que el tope de textura de §9.18.
2. **Perder el foco del DOM NO cierra la edición.** El manejador `blur` de Fabric
   (`ITextKeyBehavior`) es literalmente `blur() { this.abortCursorAnimation(); }`;
   `exitEditing` solo se alcanza desde interacciones del propio lienzo. Por eso un
   `<input type="color">` que abre el diálogo del sistema **conserva la selección**, que era
   el riesgo principal del trabajo. Lo único que se pierde es el dibujo del resaltado, y se
   recupera con `renderCursorOrSelection()` (solo exige `isEditing`, no foco).
3. **Escribir `undefined` borra el ajuste**, no lo guarda: `_extendStyles` pasa la
   declaración fusionada por `pickBy(v => v !== undefined)`. Sobre eso está construido
   "Quitar formato" para un rango; para el cuadro entero se usa `removeStyle(prop)`.
4. **Un cursor sin selección no puede llevar estilo**: `setSelectionStyles` recorre
   `start..end`, así que con el cursor plegado no escribe nada, y Fabric no tiene "estilo
   pendiente para lo siguiente que se teclee". Por eso `textRange()` devuelve `null` con el
   cursor plegado y se cae al cuadro entero — la misma regla que ya usaba la negrita.
5. **Índices planos, siempre por `get/setSelectionStyles`.** `Textbox` remapea líneas
   gráficas a lógicas con su `_styleMap`; tocar `obj.styles[línea][carácter]` a mano se
   descuadra en cuanto el texto va en varias líneas.

**Persistencia: cero trabajo.** `Text.toObject` incluye siempre `styles` y todo el guardado
pasa por `withoutLogo(canvas, () => JSON.stringify(canvas.toJSON()))`, que no filtra nada.
Los estilos por palabra viajan solos en `canvas_json` y sobreviven a guardar, recargar y
undo/redo. `collectUsedFaces` (§9.13 bug B) ya recorría los estilos por carácter, así que un
cambio de tipografía o peso en un rango se re-mide gratis.

**Conflicto cuadro/palabra.** Cambiar el color con el cuadro entero seleccionado **no** borra
las palabras coloreadas a mano — el valor por carácter manda al pintar, y se decidió
conservarlo (como Word o Canva). La salida es el botón **Quitar formato**, que limpia la
selección si la hay y, si no, todos los ajustes por palabra del cuadro.

#### Tres bugs encontrados durante la verificación

Ninguno se ve leyendo el código; los tres salieron al probar con ratón y teclado reales.

- **El lienzo no repintaba el color.** `setSelectionStyles` muta el mapa de estilos sin pasar
  por `set()`, así que **nunca marca el objeto como sucio** y Fabric vuelve a estampar el
  bitmap cacheado. La palabra se quedaba del color viejo hasta que algo invalidaba la caché,
  lo que hacía parecer que solo funcionaban tamaño y tipografía (esos llaman a
  `initDimensions`, que sí la invalida). `applyTextStyle`/`clearTextStyle` ponen `dirty = true`
  explícitamente, igual que ya hacía `lib/fonts.ts` al re-medir.
- **Enter en un campo del panel se comía la palabra.** Al devolver el foco al lienzo *durante*
  el keydown, la acción por defecto de la tecla la recibía el cuadro de texto, y Enter ahí
  **sustituye los caracteres seleccionados por un salto de línea**: confirmar un color
  borraba la palabra que se estaba formateando (el texto quedaba como `Este comentario es de` + salto + `.`). Se cancela la
  pulsación (`preventDefault`) antes de mover el foco.
- **El botón Guardar dejó de responder.** Enfocar el textarea oculto de Fabric desplaza el
  documento (Fabric lo aparca en la posición del texto, fuera del viewport si hay zoom), y
  eso ocurría con el puntero aún pulsado sobre el control: el botón se movía de debajo del
  cursor y nunca recibía el clic. Se enfoca con `focus({ preventScroll: true })`.

**Foco: qué lleva `preventDefault` y qué no.** Los botones y las muestras de color llevan
`onMouseDown` con `preventDefault` (como ya hacían la negrita y el selector de emojis), así
que no roban el foco. Los campos que hay que enfocar para escribir —hexadecimal, tamaño,
desplegable de tipografía— no pueden, y devuelven el foco al lienzo **con Enter**, no con
`change`: `change` también salta al perder el foco, es decir justo cuando el operador acaba
de pulsar otro control, y quitárselo ahí sería pelearse con él.

**Valores mixtos.** Si la selección abarca valores distintos, el campo se muestra vacío con
un `placeholder` "varios" y los botones de estilo solo se marcan activos si **todos** los
caracteres lo tienen; si no, el panel mentiría sobre lo que hay seleccionado.

**Verificado contra el build de producción** (`pnpm run build && pnpm run start`, `:8788`,
con la CSP real — regla de §10.3/§9.11), con ratón y teclado reales y midiendo los píxeles
pintados, no solo el modelo: colorear *prueba* deja `styles: [{start: 22, end: 28, style:
{fill}}]` y el `fill` del cuadro intacto; aparecen píxeles rojos y el resto sigue oscuro;
tamaño, cursiva, tipografía y contorno se acumulan sobre ese mismo rango sin tocar el cuadro;
el contorno guarda `stroke`/`strokeWidth` por carácter y `paintFirst` en el objeto; con el
cursor plegado la muestra de color recolorea el cuadro **y la palabra conserva el suyo**; la
negrita sigue alternando solo el rango en los dos sentidos; "Quitar formato" lo deja limpio;
undo restaura exactamente el mismo recuento de píxeles; la exportación sigue dando 2160×2160;
y tras **recargar** la página la palabra sigue roja y en Playfair Display mientras el resto
sigue en Montserrat. El selector de emojis sigue insertando en el cursor. Sin errores de
consola en ningún paso.

### 9.22 La interfaz se desplazaba al seleccionar texto

Reporte del usuario: «en ocasiones al seleccionar una palabra el sitio web como que se
sube, escondiendo la parte superior de la interfaz y mostrando una parte negra abajo», y
solo cuando la palabra queda por debajo del centro de la pantalla.

**Causa.** Para recibir las pulsaciones, Fabric aparca un `<textarea>` invisible de 1×1 en
la posición del cursor, lo cuelga de `document.body` y lo **recoloca en cada movimiento del
cursor o de la selección** (`updateTextareaPosition`). Sus coordenadas son **del documento**,
no de la ventana: `_calcTextareaPosition` termina sumando `canvas._offset`. Con la página
ampliada eso cae muy por debajo del pliegue —medido: `top: 1364px` en una ventana de 1000px—
así que el navegador desplaza el elemento enfocado hasta hacerlo visible.

Lo que despista es que `html, body, #app` **ya tienen `overflow: hidden`**
([`styles.css`](../src/client/styles.css)). Eso no lo impide: `overflow: hidden` quita la barra
y el desplazamiento por parte del usuario, pero el contenedor **sigue siendo desplazable por
código**, y eso incluye el "llevar el foco a la vista" del navegador. De ahí que se moviera
sin que apareciera ninguna barra y que asomara el fondo de la página como una banda negra.

**No es una regresión de §9.21.** Comprobado sacando el build del commit anterior
(`6df850a`, antes del formato por rango) y repitiendo la medición: exactamente el mismo
desplazamiento de 420px. Lo que cambió es la frecuencia — seleccionar palabras pasó a ser
algo que se hace todo el rato, así que un fallo latente se volvió cotidiano.

**Arreglo:** `installTextareaHost()` en [`lib/workspace.ts`](../src/client/lib/workspace.ts),
llamado una vez desde `main.tsx` antes de que exista ningún canvas (mismo patrón que
`installEmojiFontFallback`, §9.20). Crea un contenedor fijo del tamaño de la ventana,
recortado y sin eventos de puntero, y se lo pasa a Fabric por `hiddenTextareaContainer` —
que existe justo para esto («An alternative to attaching to the document.body»). El textarea
sigue quedando fuera de los límites de ese contenedor, así que el navegador **lo desplaza a
él** para revelar el cursor y se detiene ahí: el contenedor ya está entero en pantalla, y
nada de lo que ve el operador se mueve.

Se registra a través de `IText.ownDefaults` y no objeto por objeto. Fabric fusiona
`ownDefaults` en cada instancia al construirla, así que cubre de una vez el texto añadido
desde la barra, el restaurado de un diseño guardado, el reconstruido por deshacer y el de
una plantilla — los mismos cuatro puntos de entrada que en §9.18 hubo que ir encontrando de
uno en uno. **Ojo:** `hiddenTextareaContainer` está en `iTextDefaultValues`, de modo que cada
instancia recibe un `null` propio; asignarlo en el prototipo **no funciona**, lo tapa.

**Relacionado, ya arreglado en §9.21:** `restoreTextFocus` enfoca con
`focus({ preventScroll: true })`. Sin eso el desplazamiento ocurría con el puntero aún
pulsado sobre un control del panel, el botón se movía de debajo del cursor y no llegaba a
recibir el clic — así fue como el botón Guardar dejó de responder.

**Verificado contra el build de producción** (`:8788`, CSP real) midiendo
`documentElement.scrollTop` y la posición de la barra superior en cada paso: al entrar en
edición, al escribir, al mover el cursor al principio, al llevarlo al final y al seleccionar
una palabra baja, el desplazamiento se queda en **0** y la barra en `top: 0` (antes: 420 y
−420). El textarea vive ya en `DIV#fabric-textarea-host`. Las dos suites completas de §9.21
siguen pasando enteras, así que el textarea sigue recibiendo el teclado con normalidad.

### 9.23 Guías de centro imantadas

Empezó como una cuadrícula de tercios, solo visual, sin imán — así se decidió en su momento,
con la salvedad expresa de que «para centrar exacto se sigue yendo a ojo». El usuario pidió
lo contrario: una guía que divida el lienzo en 4 (un eje vertical y uno horizontal por el
centro, no tercios) y que además **imante** el arrastre — con **Ctrl** pulsado como escape
para colocar a mano cerca del centro sin que el imán interfiera. Mismo botón del toolbar
(ahora con icono de mira, `Crosshair`), junto al zoom; apagado por defecto, y el imán está
activo **solo mientras la guía está encendida** — es una sola decisión con dos efectos, no
dos ajustes independientes.

**Sigue siendo una capa del DOM, no objetos de Fabric** — la decisión de fondo de la versión
anterior no cambia con el imán, y merece repetirse: meter la guía en el lienzo obligaría a
excluirla a mano de cuatro sitios a la vez: del `canvas_json` (no es parte del diseño), del
historial (cada encendido sería un paso de deshacer), de la selección (una guía no es algo
que se pulse) y sobre todo **de la exportación** — `exportPNG`/`exportUploadBlob` leen el
lienzo **en vivo**, que es justamente por lo que el logo sí sale en la imagen final (§4). Una
guía colada dentro del JPEG que se sube a Twenty habría sido un mal día. Como hermana del
`<canvas>` en el DOM ([`guides-overlay.tsx`](../src/client/components/guides-overlay.tsx)),
nada de eso puede pasar por construcción — **el imán en sí vive aparte, en
[`lib/snapping.ts`](../src/client/lib/snapping.ts)**, enganchado al evento `object:moving` de
Fabric: mueve el objeto real en el lienzo, pero nunca toca el DOM de la guía ni al revés; lo
único que cruza de un lado a otro es qué eje quedó enganchado, para que la línea correspondiente
se resalte.

**Por qué el imán no vive en la propia guía visual.** `GuidesOverlay` es
`pointer-events: none` a propósito (§9.23 original) — nunca puede ser ella quien intercepte
el arrastre. El imán tenía que enganchar el propio Fabric, así que es un `canvas.on(
"object:moving", ...)` más, registrado una vez por página dentro de `registerCanvas`
(`use-canvas.ts`, el mismo sitio que todos los demás `canvas.on(...)` del editor) — no un
listener nuevo por objeto.

**Cómo decide qué enganchar:**

- **Solo el centro del objeto, por eje por separado** (decisión del usuario): se compara
  `target.getCenterPoint()` contra `(pageWidth/2, pageHeight/2)` en cada eje de forma
  independiente, así que se puede centrar en horizontal y seguir moviendo libre en vertical.
  Los bordes no enganchan — solo el centro.
  Se usa `getCenterPoint()`/`setPositionByOrigin(..., "center", "center")`, nunca aritmética
  sobre `left/top`: es lo único que funciona igual para un objeto suelto, uno rotado y una
  `ActiveSelection` (arrastre de varios objetos a la vez) sin tener que tratar cada origen
  como caso aparte.
- **Tolerancia en píxeles de pantalla, no de diseño** (`8px / zoom`): al zoom por defecto
  (`0.58`) son ~14 unidades de diseño, pero el radio de enganche se *siente* igual a
  cualquier zoom — mismo criterio que ya usa el grosor de la línea (`1 / zoom`).
- **Ctrl (o Cmd) desactiva el imán mientras se mantiene pulsado**, leído directamente del
  evento nativo de cada tick de `object:moving` (`opt.e.ctrlKey`/`metaKey`), no de un
  `keydown`/`keyup` global: no hay ningún listener que registrar ni limpiar, y no se queda
  "pegado" en encendido si la ventana pierde el foco con la tecla aún pulsada. Cmd se trata
  igual que Ctrl por paridad con el zoom con rueda de `canvas-area.tsx`, que ya hace lo mismo.
  **Límite conocido y documentado en el propio código:** como el evento solo se dispara al
  mover el ratón, pulsar Ctrl *después* de haberse quedado quieto sobre el centro no libera
  el objeto hasta el siguiente movimiento — el comportamiento esperable, no un listener global
  de más.
- **El historial no necesita nada nuevo**: `object:modified` ya dispara `saveHistory`
  ([use-canvas.ts](../src/client/hooks/use-canvas.ts)) y salta *después* de soltar, así que la
  posición ya imantada entra sola en el `Ctrl+Z`.

**Resaltado de la línea enganchada** (pedido por el usuario): mientras un eje está
enganchado, esa línea pasa al color de acento (`#6366f1`, el mismo del anillo de página
activa y de los tiradores de Fabric) y grosor `2 / zoom`; al soltar (`mouse:up`) vuelve a su
estilo normal. El estado vive en `use-canvas.ts` como `{ pageId, x, y }` — **con la página
incluida**, porque el overlay se pinta en todas las páginas a la vez (una por lienzo) y solo
debe resaltarse la que se está arrastrando de verdad; el *setter* descarta la actualización
si nada cambió (`prev` se devuelve tal cual), porque el handler corre en cada tick del ratón
y sin eso sería un render de más por cada píxel de arrastre.

Dos detalles heredados de la versión de tercios, sin cambios:

- **El grosor se divide por el zoom.** Todo el árbol del lienzo va escalado por CSS
  (`canvas-area.tsx`), así que una línea de 1px se pintaría a 0.58px con el zoom por defecto
  y casi desaparece. `1 / zoom` la mantiene en un píxel real a cualquier zoom.
- **Núcleo claro con halo oscuro** (`rgba(255,255,255,.7)` + `box-shadow` negro). Un color
  único no vale: debajo puede haber la tarjeta blanca, una foto clara o una oscura.

Se dibuja sobre **la página**, no sobre el área de trabajo: el margen existe para alcanzar
los tiradores que se salen (§9.13), y el centro solo significa algo dentro de lo que se
exporta.

`showGuides` sigue viviendo junto al zoom en `use-canvas.ts`, como lo que es: un ajuste del
visor. No se guarda en ningún sitio, así que al recargar vuelve a estar apagada (y el imán
con ella).

**Verificado contra el build de producción** (`:8788`, CSP real — regla de §9.11/§10.3),
con ratón real (Playwright) y comprobando la posición exacta persistida en `canvas_json`
via API, no solo lo que se ve en pantalla: arrastrar una forma a pocos píxeles del centro
suelta con `getCenterPoint()` en exactamente `(540, 540)` sobre una página 1080×1080, y la
línea correspondiente se resalta durante el arrastre y vuelve a su color al soltar; repetir
el mismo arrastre **con Ctrl mantenido durante todo el movimiento** deja el objeto en la
posición natural del cursor (`546.9, 545.17` en la prueba, sin redondear a 540) y sin ningún
resaltado — el imán queda desactivado de verdad, no solo visualmente; apagar el botón de
guías y repetir el arrastre da el mismo resultado sin imán; con dos objetos seleccionados a
la vez el centro del grupo engancha igual, sin descolocar los objetos que contiene; tras un
arrastre imantado, `Ctrl+Z` devuelve el objeto a su posición previa; y la comprobación que de
verdad importa — **el PNG exportado es idéntico byte a byte (mismo SHA-256) con la guía
encendida y apagada** — confirma que nada de esto puede acabar dentro de la imagen que sube a
Twenty. Sin errores de consola en ningún paso.

### 9.24 Efectos del texto: sombra, resplandor, hueco y fondo

Petición del usuario: «más efectos para las letras, quiero uno que añada como un contorno
sombreado». Aclarado con vistas previas, resultó ser **sombra proyectada**; añadió además
**resplandor**, **hueco** y **fondo del texto**. Todo vive en
[`lib/text-effects.ts`](../src/client/lib/text-effects.ts), el equivalente para la letra de lo
que `lib/effects.ts` hace con la foto (§9.14): entre los dos cubren las dos salidas al mismo
problema — calmar la imagen, o hacer el texto lo bastante fuerte como para que dé igual.

#### Tres cosas de Fabric que deciden el diseño

1. **Un objeto tiene exactamente una ranura `shadow`.** Un resplandor *es* una sombra sin
   desplazamiento y con más desenfoque, así que sombra y resplandor **no pueden coexistir**.
   Por eso son un selector `Ninguno | Sombra | Resplandor` y no dos casillas que se pisarían
   la una a la otra en silencio.
2. **`shadow` es de objeto, no por carácter** — no está en `styleProperties` (§9.21). Pasa
   igualmente por `applyTextStyle`, porque `splitTextStyleProps` desvía al objeto lo que no
   es por carácter, pero **una selección no puede acotarla**. En cambio
   `textBackgroundColor`, `fill` y `stroke` sí son por carácter, así que el fondo del texto y
   el hueco **sí siguen a la palabra seleccionada**.
3. **La sombra se salta el contorno salvo que se le pida.** `_renderTextStroke` llama a
   `_removeShadow` cuando `shadow.affectStroke` es `false`, que es lo normal. Sin tocarlo,
   una letra con contorno proyecta la sombra solo de su relleno y el contorno parece pegado
   encima. `affectStroke: true` hace que la silueta entera la proyecte como una sola forma —
   es literalmente lo que convierte esto en el «contorno sombreado» que se pidió.

**El tipo de efecto no se guarda aparte**: se deduce del desplazamiento (sin desplazamiento
= resplandor). Así todo cabe dentro del `shadow` que Fabric ya serializa, sin nada que
registrar en `customProperties` ni que perder al pasar por `canvas_json`. La intensidad viaja
como el alfa del color (`rgba(...)`), leído de vuelta con `fabric.Color`, para que el
selector de color siga siendo un selector de color.

#### Hueco: un intercambio, no un estado oculto

Activarlo mueve el color de la letra **al contorno**; desactivarlo lo devuelve al relleno y
limpia el contorno. Al ser una involución exacta, pulsar el botón dos veces devuelve
exactamente lo que había, y no hay ningún «color anterior» guardado que pueda quedar obsoleto
al recargar. Pisa un contorno previo a propósito: la alternativa pierde más — una palabra
roja con contorno negro se quedaría solo en negro, y el color que el ojo sigue desaparecería
sin vuelta atrás. Crear el contorno al entrar no es opcional: relleno transparente sin trazo
es una palabra invisible, y se lee como que el botón ha borrado el texto.

#### Un bug encontrado en la verificación

El contorno del hueco salía de **1px** en vez de derivarse del cuerpo de la letra: se le
estaba pasando `strokeWidth` tal cual, y **Fabric deja ese valor en 1 aunque no haya ningún
contorno** — exactamente la trampa que el comentario de `applyOutline` ya advertía desde
§9.15. Con letra de 48px eso es un filo de pelo. Ahora se pasa `outlineWidth`, que es el
valor ya corregido por «no hay color de trazo ⇒ no hay contorno».

**Verificado contra el build de producción** (`:8788`, CSP real), midiendo píxeles pintados
además del modelo: encender la sombra pasa de 16.610 a 33.060 píxeles con tinta, o sea que se
pinta de verdad y no solo se guarda; el `canvas_json` recoge `offsetX/Y`, `affectStroke: true`
y el color en `rgba`; el deslizador de distancia llega hasta la sombra; cambiar a resplandor
**sustituye** la sombra en vez de acumularse (una sola ranura, desplazamiento 0); al recargar
el panel vuelve marcando «Resplandor» y no «Ninguno»; «Ninguno» la borra del diseño guardado;
el hueco deja `fill: transparent` con contorno de 2px del color que tenía la letra y vuelve
limpio, incluso con un contorno azul previo; el fondo del texto se guarda **solo en el rango**
`22..28` y el cuadro no recibe ninguno; y la exportación sigue dando 2160×2160. Las suites
completas de §9.21 y §9.23 siguen pasando enteras. Sin errores de consola.

### 9.25 «Mejorar»: la receta de noticia local, sin IA

El usuario venía pasando cada imagen por un modelo de imagen con un prompt largo, y pidió
poder aplicar «esos efectos» desde el editor con un botón **Mejorar**, más poder configurar
cada uno por separado.

**Al escribir el prompt como valores concretos, resulta que casi nada de él necesita un
modelo.** Buena parte de su extensión son prohibiciones —«NO CAMBIES, NO REGENERES, NO
RECORTES, NO INVENTES, NO CAMBIES LAS DIMENSIONES»— y todas se cumplen aquí **por
construcción**, porque la fotografía no se repinta nunca: es un objeto del lienzo con
filtros encima. Lo que queda es un puñado de filtros y de ajustes tipográficos.

El argumento decisivo, sin embargo, es otro: **por el modelo, el titular vuelve como
píxeles**. Una errata obliga a regenerar la imagen entera. Aplicado al lienzo sigue siendo
texto real — editable, seleccionable palabra a palabra (§9.21), y guardado en `canvas_json`.

Correspondencia entre el prompt y lo que ya existía:

| Prompt | Dónde |
|---|---|
| Mantener foto, encuadre, dimensiones; no recortar ni inventar | Imposible violarlo: no se regenera |
| Velo oscuro semitransparente | Scrim, §9.14 |
| Titular Montserrat ExtraBold blanco | El peso 800 ya venía en `public/fonts` |
| Centrado, interlineado compacto, tracking reducido | Controles existentes |
| Sombra negra difusa, sin contorno grueso | §9.24 |
| Palabra destacada en otro color | §9.21 |
| Logo en su sitio | §4 |
| **Nitidez** y **contraste** | Nuevos: `Convolute` y `Contrast` |
| **MAYÚSCULAS** y **centrar el bloque** | Nuevos, en `lib/enhance.ts` |

**Dos botones, no uno** (decisión del usuario): «Mejorar foto» en el panel Bg y «Mejorar
titular» en el panel de texto. Reencuadrar un titular ya colocado a mano es lo más intrusivo
de la receta, así que se decide aparte.

#### Detalles que importan

- **El orden de los filtros no es arbitrario.** La nitidez va primero, sobre la foto aún
  intacta: un desenfoque posterior la desharía, y afilar *después* de subir el contraste
  exagera los halos que el propio contraste crea.
- **El kernel de nitidez suma 1.** `sharpenMatrix` interpola el laplaciano de 5 puntos con
  la identidad, así que a 0 deja la foto igual y los pesos siempre suman uno — un kernel que
  no suma 1 aclara u oscurece la imagen entera en silencio, que es la forma habitual de que
  esto salga mal.
- **Las mayúsculas solo se aplican si la longitud no cambia.** `styles` va indexado por
  posición de carácter, así que una conversión que alargue el texto (ß→SS) descuadraría el
  formato por palabra. En español no ocurre (á→Á), pero la guarda está escrita.
- **Se re-centra dos veces.** Montserrat 800 casi nunca está descargada al pulsar el botón,
  así que la primera medida es la de la fuente de reserva (§9.13 bug B); `syncCanvasFonts`
  resuelve y se vuelve a centrar con las métricas reales.
- **La receta se aplica al cuadro entero**, nunca al rango seleccionado: es un preset de
  maquetación, y acotarlo a una palabra dejaría el resto del titular en la fuente y el
  tamaño viejos.
- Todos los valores siguen siendo deslizadores normales (nitidez y contraste son nuevos en
  el panel Bg), así que la receta es un punto de partida y no una caja negra. Ctrl+Z la
  deshace.

**Verificado contra el build de producción** (`:8788`, CSP real) con una foto sintética
detallada, midiendo la imagen además del modelo: tras «Mejorar foto» la luminancia media baja
de 119,6 a 64,7 (oscurece de verdad) pero se queda muy por encima de negro (la foto sigue
viéndose, que es lo que el prompt pide dos veces), y la energía de bordes sube de 1,128 a
1,317 (la nitidez y el contraste hacen algo medible); el `canvas_json` guarda
`Convolute + Contrast + Brightness` y un scrim, y el `src` de la imagen **sigue siendo la URL
original**, no un `data:` — o sea que la foto no se sustituyó. Tras «Mejorar titular»: texto
en mayúsculas con acentos intactos, Montserrat 800, `#ffffff`, centrado, `lineHeight 1.05`,
`charSpacing -20`, sin contorno, sombra de 13px de desenfoque, centro horizontal exacto en
540,0 y ancho 886 sobre 1080 (márgenes laterales). La exportación sigue dando 2160×2160 y las
suites de §9.21, §9.23 y §9.24 siguen pasando enteras. Sin errores de consola.

**Lo que esto NO hace:** no llama a ninguna IA. Si algún día se quiere el acabado concreto de
un modelo de imagen (por ejemplo un reencuadre generativo), eso sería un endpoint nuevo con
su clave de API, y habría que asumir que el texto deja de ser editable.

### 9.26 Plantilla automática de eventos

Petición del usuario: para los eventos, «una especie de estructura que siempre se repita y
sea variable con respecto a los campos disponibles», de modo que abrir el editor con un
evento requiera poca edición manual. Las noticias no cambian en nada.

Un evento no es una foto con un titular: es un registro con una docena de datos publicables
(cuándo, dónde, cuánto, de qué tipo) que hasta ahora había que teclear a mano en el lienzo
mirando la ficha de Twenty en otra pestaña.

#### Dos hechos de los datos reales que decidieron el diseño

Verificados por MCP contra la instancia (98 registros, 39 inspeccionados campo a campo):

1. **Las fechas están en UTC y hay que pintarlas en `Europe/Madrid`.** El espectáculo cuya
   descripción dice «21:30 h» está guardado como `2026-08-22T19:30:00.000Z`. Formatear en
   UTC —o fiarse de la zona del navegador— publica la hora equivocada en la imagen.
2. **La «Imagen» de un evento casi nunca es una foto de prensa: es un cartel** que ya lleva
   impresos el nombre, la fecha y el lugar (`cartel-final-rmf-alicante-598x1024.jpg`,
   `Cartel-Actualizado-2026-1-768x960.jpg`). Eso condiciona el encuadre y, sobre todo,
   explica el límite conocido del final de esta sección.

Otros: `municipio` siempre relleno; `direccion` a veces vacía; `organizador` y
`correoContacto` **vacíos en los 39 registros**, así que ni se piden; los campos vacíos
llegan como `""` y no como `null` (se normalizan en el servidor, `blankToNull`); muchos
nombres traen un separador (`|`, guión) que ya divide título y subtítulo.

#### Piezas

- **`src/server/twenty.ts`** — `TwentyObjectDef` gana `fieldsSelection`/`readFields`, ambos
  **opcionales**: `news` no los define y su query se construye idéntica a la de antes, así
  que no hay forma de que esto la afecte. `TwentyRecord` gana `fields`, que para una noticia
  es `null`.
- **`src/server/index.ts`** — `DEFAULT_CANVAS_SIZE` por tipo de objeto: `news` 1080×1080,
  `event` **1080×1350** (4:5 aprovecha mucho mejor un cartel vertical y ocupa más pantalla
  en el feed). Solo afecta a diseños nuevos; los ya creados conservan su tamaño.
- **`src/client/lib/event-fields.ts`** (nuevo) — datos crudos → texto publicable. Sin
  dependencias: `Intl.DateTimeFormat` con `timeZone: "Europe/Madrid"` cubre todo. Aquí viven
  las reglas de fecha, `CATEGORY_LABELS`, la primera frase de la descripción y el troceo del
  nombre en título + subtítulo.
- **`src/client/lib/event-template.ts`** (nuevo) — dónde se coloca cada cosa. **Nada tiene
  posición absoluta**: los bloques se declaran en orden, se miden de verdad y se apilan
  anclados **por abajo**; el que no tiene dato no se crea y su hueco no existe. Anclar por
  abajo es lo que mantiene la composición estable cuando el titular pasa de dos líneas a
  cuatro.
- **`src/client/components/event-panel.tsx`** (nuevo) — sección «Evento» del panel
  izquierdo, visible solo si el diseño viene de un evento: «Rehacer plantilla», el
  conmutador de modo, y la lista de campos encontrados/vacíos (la superficie de diagnóstico
  de la pregunta que se va a hacer siempre: «¿por qué no sale la fecha?»).

#### Los dos modos, y por qué el umbral está donde está

- **«Cartel entero»**: el cartel se ve completo (contain) sobre un fondo hecho con la misma
  imagen a *cover*, desenfocada y oscurecida; la ficha de datos va debajo.
- **«A sangre»**: la imagen ocupa la página con degradado inferior y el bloque encima — el
  layout de las noticias.

La elección es automática por proporción, pero el umbral (`ASPECT_TOLERANCE = 1.08`) es
deliberadamente **estrecho**, y el motivo no es geométrico: llevar un cartel a sangre hace
dos daños a la vez, lo recorta y pone nuestro bloque encima de los datos que el cartel ya
daba. Como no hay forma fiable de distinguir un cartel de una fotografía, el umbral se
inclina al lado que no pierde información: solo va a sangre lo que encaja **sin recortar
prácticamente nada**. Para el resto está el conmutador, a un clic.

#### Orden de operaciones (lo delicado)

`page-canvas.tsx` pasa de dos ramas con callbacks a medias a un único `bootstrap()`
secuencial, porque la composición depende de dos cosas asíncronas: **el fondo cargado** (para
conocer la proporción y elegir modo) y **las fuentes cargadas** (para medir el texto).

```
loadFromJSON → applyWorkspaceClip → normalizeBackgroundSource → applyLogoToCanvas
  → GET /api/twenty/:type/:id
  → applyBackgroundToCanvas({ preserveFraming, pageWidth, pageHeight })   ← ahora SÍ se espera
  → composeEventOnCanvas(...)  [solo si la página está en blanco y es un evento]
  → scheduleSave()
```

Dentro de `composeEventTemplate` se **apila dos veces**, con `syncCanvasFonts` en medio. No
basta con recolocar un objeto como hace «Mejorar titular» (§9.25): si el titular pasa de dos
líneas a tres al llegar Montserrat 800 real, se mueve todo lo que va debajo — hay que
re-apilar entero.

#### Un bug latente que este trabajo activó, y dos que introdujo

- **Tamaño de página capturado obsoleto.** `page-canvas.tsx` monta con `deps: []` y usaba el
  `width/height` capturado dentro de continuaciones asíncronas; `applyBackgroundToCanvas`
  además cerraba sobre `canvasWidth/canvasHeight` del hook. Mientras todo medía 1080×1080 no
  se notaba, pero el efecto que sincroniza el tamaño con el diseño (`app.tsx`) corre **un
  render después** del montaje, así que con 1080×1350 la página se recortaba a un cuadrado y
  el *cover* del fondo se calculaba contra la altura equivocada. Arreglado con un `sizeRef`
  reasignado en cada render (el patrón de `onActivateRef`) y un `pageWidth`/`pageHeight`
  explícito en las opciones de `applyBackgroundToCanvas`.
- **`customProperties` no se hereda como parece.** `toObject()` serializa
  `propertiesToInclude.concat(FabricObject.customProperties, this.constructor.customProperties)`.
  Registrar el marcador solo en la clase base **no basta**: `Textbox` no declara
  `customProperties` propia y por tanto la hereda —ahí sí aparecía—, pero `Rect` y
  `FabricImage` sí la declaran (`effects.ts` y `background.ts` escriben las suyas) y esa
  propiedad propia **tapa** la heredada. Observado en el `canvas_json` guardado: los textos
  conservaban su rol y la píldora y el cartel lo perdían, con lo que al recargar «Rehacer
  plantilla» ya no sabía que existían y **cada pasada dejaba un cartel más encima del
  anterior** — el bug de §9.12 otra vez, por otra puerta. Se registra clase por clase y
  **conservando** lo que cada una ya tuviera.
- **`clone()` copia las propiedades registradas**, así que el cartel del modo cartel nacía
  marcado como fondo (`_isBgImage`) y `findBackgroundImage` lo devolvía a él: el refresco
  desde Twenty habría sustituido el cartel en vez del fondo. Se borra la marca al clonar.
- `normalizeBackgroundSource` se generalizó a **todas** las imágenes (era el quinto punto de
  entrada que §9.18 no cubría): el cartel también vuelve de `loadFromJSON` a resolución de
  cámara y el filtro del fondo lo truncaría.

#### Historial y guardado

`composeEventOnCanvas` envuelve la composición en `isRestoringRef` —el mismo mecanismo que
usa `loadTemplate`— así que los ~10 objetos que añade **no** son diez pasos de deshacer.
Distingue dos usos: la composición automática **sella** el historial en una sola entrada (es
el estado inicial del documento; deshacer hasta una página en blanco no es un estado útil),
mientras que «Rehacer plantilla» deja **una** entrada, de modo que `Ctrl+Z` devuelve
exactamente lo que había antes del clic. El snapshot inicial diferido de `registerCanvas`
(100 ms) consulta ahora un `historySealedRef` antes de escribir, o machacaría lo compuesto.

Y se llama a `scheduleSave()` al terminar: `saveDesign` ignora las páginas cuyo JSON sea
`"{}"`, que es justo la condición de «primera vez» — sin guardar, la página seguiría
contando como en blanco y **se recompondría en cada apertura**, pisando lo editado.

#### Verificado contra el build de producción

`pnpm run build && pnpm run start` en `:8788` con CSP real (regla de §9.11/§10.3), con
Playwright y leyendo el `canvas_json` persistido por la API, no solo lo que se ve:

- Las nueve reglas de fecha, contrastadas contra lo que dice la **descripción del propio
  registro**: `19:30Z` → «Sábado 22 de agosto · 21:30 h» y `07:30Z` → 09:30, que es lo que
  ponen sus textos. Las madrugadas (`23:30 → 07:00` Madrid) salen como una sola noche, no
  como dos días.
- Composición real de tres eventos: orden del stack `fondo → velo → [cartel] → categoría →
  título → subtítulo → fecha → lugar → [píldora] → precio`, **cero solapes** (medidos par a
  par), todo dentro de la página, un solo fondo, sin `data:image` en el `canvas_json`.
- Campos ausentes: sin `direccion` el lugar sale solo con el municipio; con `precio:
  DE_PAGO` la píldora no se crea y el resto sube a ocupar su sitio.
- Modo cartel: 563×691 en (259, 80), la ficha empieza en y=851 — no se pisan; proporción del
  bitmap conservada (0.814).
- Persistencia: tras recargar, el `canvas_json` es **idéntico**, con exactamente un cartel y
  un fondo (no se recompone ni se duplica).
- `Ctrl+Z` tras cambiar de modo, exportación **2160×2700** (2× de 1080×1350), y una noticia
  real abierta en paralelo: 1080×1080, imagen + titular, sin sección «Evento» ni bloques de
  evento. Sin errores de consola en ningún paso.

#### Límite conocido

Cuando el cartel de origen ya trae impresos el nombre, la fecha y el lugar —lo habitual—, la
ficha generada **repite** esa información. En modo cartel queda separada debajo, que es la
disposición normal de un post de agenda; a sangre queda encima y se nota. No hay forma fiable
de detectar «esta imagen ya lleva el texto», así que la decisión es editorial: el conmutador
de modo y el borrado manual de un bloque son la salida. Si acabara siendo molesto, lo natural
sería un tercer modo «solo cartel» que dejara únicamente la franja de datos que el cartel no
da (o ninguna).


### 9.27 Los tres formatos, los dos temas de marca y el campo Imagen Story

Cuatro cambios pedidos sobre la plantilla de §9.26: que los tres presets de tamaño sean
utilizables de verdad, que el formato vertical vaya a su propio campo del CRM, que haya dos
temas de color con la paleta de la marca, y que la etiqueta de precio sea más pequeña.

#### La plantilla se re-apila al cambiar de tamaño

`relayoutEventTemplate` (en `event-template.ts`) recoloca los bloques que ya existen contra
el nuevo borde inferior, sin volver a pedir nada a Twenty ni tocar los textos. Los cuerpos
de letra van en proporción al **ancho** y los tres presets miden 1080 de ancho, así que lo
único que cambia de verdad es el anclaje vertical y cuánto sitio hay.

El titular se devuelve a su cuerpo nominal antes de re-ajustarlo: `fitToLines` solo sabe
encoger, así que sin ese reinicio cada cambio de tamaño lo dejaría un poco más pequeño que
el anterior, sin vuelta atrás.

`setCanvasSize` (`use-canvas.ts`) hace además dos cosas que antes no hacía: **reencaja el
fondo** —estaba ajustado contra la página anterior, y al pasar de cuadrado a historia se
quedaría cubriendo poco más de la mitad— y llama a este re-apilado.

#### Dos bugs que solo aparecieron al probarlo

- **El tamaño no se persistía.** `saveDesign` solo mandaba `canvas_json`; el `width`/`height`
  del diseño no se actualizaba nunca, así que al recargar volvía el formato original con la
  maqueta del nuevo. Ahora `useDesigns` recibe un `getCanvasSize` y lo envía (el endpoint
  `PUT /api/designs/:id` ya aceptaba ambos campos).
  **Y ese getter tiene que leer de un ref, no del estado**: lo consume el guardado
  *diferido*, de modo que quien llama a `scheduleSave()` justo después de cambiar de tamaño
  estaría usando todavía el callback del render anterior — a los 2 s se guardaba el tamaño
  viejo. Es el mismo tipo de fallo que §9.26 arregló en `page-canvas.tsx`, por otra puerta.
- **La píldora de precio se colocaba encima de su texto al re-apilar.** El z-order se
  calculaba con `moveObjectTo(backdrop, indexOf(texto))`, que funciona cuando el par se
  acaba de insertar pero no cuando ya venía colocado de un `loadFromJSON`: ahí dejaba el
  rectángulo tapando la palabra. Ahora se suben los dos al frente en orden, que es exacto en
  ambos casos (los bloques no se solapan entre sí, y el logo se recoloca al final).

#### El formato vertical va a "Imagen Story"

> **Desfasado en §9.35 en dos puntos**: hoy **`news` también tiene `imagenStory`** (el
> usuario lo añadió después), y el destino ya **no se deduce de la proporción del lienzo**
> sino del formato declarado en el enlace. El resto sigue vigente.

Comprobado por MCP: `eventCustom` tiene `imagenStory` además de `imagenEditada`; **`news`
no lo tiene** (cierto cuando se escribió esto; ver el aviso de arriba). Así que
`TwentyObjectDef` gana un `storyImageField` opcional y
`setRecordEditedImage` recibe un `target` (`"feed" | "story"`) y **devuelve el campo que ha
escrito**. Si se pide historia sobre un objeto que no la tiene, cae al campo de siempre en
lugar de fallar — perder el trabajo por un campo que falta en el CRM sería peor.

El cliente decide el destino por la proporción del lienzo (`height >= width * 1.7`), que
separa con holgura los tres presets: 1080×1920 da 1.78 y el siguiente más alto, 1080×1350,
se queda en 1.25. El toolbar muestra en qué campo ha escrito, porque con tres formatos
disponibles esa es la única señal que distingue una subida correcta de haber exportado el
formato equivocado.

#### Dos temas con la paleta de El Faro

Azul noche `#0a2540`, ámbar `#f4a825` y crema `#fbf7f0`.

|  | tinta clara (foto oscura) | tinta oscura (foto clara) |
|---|---|---|
| titular, fecha | crema | azul noche |
| categoría | ámbar | azul noche |
| píldora | ámbar sobre azul noche | ámbar sobre azul noche |
| separación del fondo | sombra azul noche, desplazada | halo crema, sin desplazar |
| velo | oscuro | claro |
| brillo del fondo | se oscurece | se aclara |

No son "el mismo diseño en otro color": lo que cambia es de qué lado está el contraste. Con
tinta oscura, la sombra que separa el texto de la foto desaparece y hace falta lo contrario,
un halo claro; y el velo tiene que ir en el mismo sentido, o el tema oscuro pintaría letras
azul noche sobre una foto que acabamos de ennegrecer. Por eso `applyScrim` acepta ahora un
**tono** (`ScrimTone`, con `_scrimTone` registrado en `customProperties`) y `setScrim`
conserva el que hubiera puesto el tema: tocar la intensidad del velo desde el panel Bg no
debe devolverlo a oscuro y arruinar un diseño de tinta oscura.

El ámbar sobrevive en los dos temas pero de forma distinta: como **texto** solo funciona
sobre fondo oscuro (sobre crema se queda en ~2.5:1), así que en el tema oscuro se retira del
rótulo de categoría y se queda donde sí rinde, la píldora — un bloque sólido con texto azul
noche encima, que es un contraste holgado.

Como el modo, el tema se **deduce** del lienzo (`_tplTheme`) en vez de guardarse aparte.

#### Verificado contra el build de producción

`:8788` con CSP real, con Playwright y leyendo tanto el `canvas_json` persistido como el
registro en Twenty:

- Los tres formatos: 1080×1350 → 1080×1920 → 1080×1080, con el **margen inferior exacto de
  80 px en los tres** y cero solapes; el tamaño persiste en el diseño y el orden del stack
  se mantiene `… → priceBg → price`.
- Los dos temas: colores, dirección de la sombra (`offsetY 5` con sombra azul noche frente a
  `offsetY 0` con halo crema) y tono del velo (`rgba(0,0,0,.8)` frente a
  `rgba(251,247,240,.8)`) cambian los dos a la vez.
- Destino de publicación contra el Twenty real: 1080×1920 escribe en **`imagenStory`** y
  1080×1350 en **`imagenEditada`**, confirmado leyendo el registro de vuelta. Las dos
  escrituras de prueba revertidas a vacío después.
- Precio a 27 px (antes 34), sin errores de consola en ningún paso.

**El subtítulo sale solo del campo `subtitulo`.** Se probó a deducirlo del trozo que
hubiera detrás del separador del nombre o de la primera frase de `descripcion`, y las dos
fuentes se descartaron por lo mismo: son adivinanzas. La descripción está redactada para la
ficha web, no para un post, y lo que salía de ahí había que reescribirlo casi siempre. Si
nadie lo ha escrito en el CRM, **no hay subtítulo** y el bloque no se crea — que es
exactamente lo que la plantilla ya sabe hacer con cualquier campo vacío.

El nombre se sigue partiendo por el separador (`|`, guión suelto) para quedarse con la
parte de delante como titular: uno con `|` dentro no se lee bien a cuerpo grande. Lo de
detrás simplemente se descarta.

Como `descripcion` ya no la usa nadie, se dejó de pedir a Twenty: una llamada más ligera y
un campo menos que mantener en el tipo.


### 9.28 Plantilla de noticias (opcional)

> **Al día en §9.29**, que rediseñó tres cosas de esta sección: la franja pasó de sólida a
> translúcida con la foto desenfocada detrás, el chip bajó de 38 a 30 px y el formato por
> defecto de una noticia pasó a 1080×1350. Lo demás sigue tal cual se describe aquí.

Las noticias tenían el trato de siempre: foto a sangre y el titular como un cuadro de texto
suelto encima, que había que colocar, dimensionar y hacer legible a mano en cada post (velo,
sombra, «Mejorar titular»). Ahora hay una plantilla que hace ese trabajo de una vez, con un
diseño distinto al de los eventos y ya definido por el usuario: **foto arriba, franja de color
sólido abajo** con el chip de sección, el titular y el pie. El titular no puede superponerse a
la foto, así que ese trabajo de legibilidad desaparece.

**Es opcional, no automática**: abrir una noticia deja la página exactamente como siempre
—foto a sangre y el titular como cuadro de texto suelto— y la plantilla se pone y se quita
desde la sección «Noticia» del panel izquierdo. Es la diferencia deliberada con los eventos,
donde sí se compone sola. Los eventos no se tocan.

#### Lo que dicen los datos reales de `news` (verificado por MCP, 658 registros)

- **`categoria` es un enum de cuatro valores** —`ACTUALIDAD`, `DEPORTE`, `CULTURA`,
  `EDUCACION`— y a veces llega `null` (187 registros). Consecuencia directa: **no existe una
  sección «Sucesos»**, así que el rojo `#b3261e` de la guía de marca no tiene ningún valor al
  que aplicarse y se deja fuera.
- **Los titulares son largos de verdad**: 95-100 caracteres es lo normal. Eso es lo que
  decide las dos piezas más delicadas del diseño, la tipografía y el alto de la franja.
- `publicarEn` está casi siempre vacío, y el pie no lleva fecha (decisión del usuario: solo
  `@elfarodealicante`), así que no hay ninguna regla de zona horaria que mantener aquí.
- `news` **no tiene `imagenStory`**: una noticia en 1080×1920 cae a `imagenEditada`, que es
  lo que ya hacía `setRecordEditedImage` (§9.27) — no hizo falta tocar nada. **Ya no es
  cierto**: el usuario añadió el campo después y §9.35 lo activa para `news`.

#### Barlow Condensed, un activo nuevo

`public/fonts/Barlow-Condensed/{400,500}.woff2` (subset latin, OFL, mismo camino que las 36
caras anteriores) + sus `@font-face` y la familia en `FONT_FAMILIES`, así que también está en
el desplegable del panel derecho.

No es un capricho de la guía: un titular de 98 caracteres en 952 px no entra en 3 líneas a
66 px con Inter o Montserrat (≈28 caracteres por línea) y sí con una condensada (≈34). Solo
los dos pesos que el diseño admite, regular y medio.

#### La franja se dimensiona a partir del contenido

El diseño fija la franja en el 62 % de la altura, el titular entre 96 y 66 px y un máximo de
3 líneas. Con los titulares reales las tres condiciones no siempre caben a la vez, y el
usuario eligió qué cede: **la franja crece hacia arriba**.

`layout()` (en [`lib/news-template.ts`](../src/client/lib/news-template.ts)) lo resuelve en este
orden, que es lo que hace que la regla innegociable se cumpla por construcción:

1. Se mide todo lo que no es el titular (chip, cifra, línea, pie) y sus separaciones.
2. `fitHeadline` elige el **mayor** cuerpo entre 96 y 66 px que quepa en 3 líneas *y* en el
   hueco que deja la franja en su posición nominal. Las dos condiciones hacen falta: solo con
   "≤ 3 líneas", un titular corto se quedaría a 96 px empujando la franja muy por encima del
   62 %; solo con el hueco, uno largo se partiría en cinco líneas.
3. El contenido se ancla **por abajo** (el pie clavado a 48 px del borde) y la franja se
   calcula **después**, a partir de lo que ha ocupado: `bandTop = min(62 %, arriba del
   contenido − 64)`.
4. La foto se encaja en lo que queda: cover sobre la banda superior, centrada en horizontal y
   **anclada al tercio alto** (`PHOTO_ANCHOR = 0.25`, se descarta el 75 % del excedente por
   abajo), que es lo que salva las cabezas en una foto de prensa.

Medido: un titular de 63 caracteres deja la franja en el 62,0 % exacto con el titular a
82 px; uno de 98 la sube al 59,5 % con el titular a 66 px y 3 líneas. En los dos, margen
inferior de 48,0 px y ningún bloque por encima del borde de la franja.

#### Marca propia `_nwRole`, no la `_tplRole` de los eventos

Reutilizar la marca de la plantilla de eventos habría sido un bug garantizado:
`relayoutEventTemplate` corre sobre **todos** los lienzos desde `setCanvasSize` y le basta
encontrar un objeto con `_tplRole: "title"` para re-apilar la página como si fuera un evento.
Con propiedades distintas las dos plantillas no pueden interferir, y el registro clase por
clase repite el mismo cuidado que documenta §9.26 (`Rect` declara su propia
`customProperties` y **tapa** la de la clase base).

#### El z-order es un tramo contiguo encima de la foto, no un "subir al frente"

La franja es opaca, así que el orden importa más que en la plantilla de eventos. Los bloques
se mueven a posiciones consecutivas **justo encima de la foto** (`moveObjectTo`) en vez de
subirlos al frente: subirlos dejaría cualquier objeto que el operador haya añadido a mano por
*debajo* de la franja, y su trabajo desaparecería al cambiar de formato. Así lo añadido a
mano se queda arriba, que es lo que cualquiera espera.

#### El logo se deduce de la franja (y se mide por su parte opaca)

El diseño quiere la marca arriba a la izquierda, a 48 px de los dos bordes y con 66 px de
alto; hoy iba arriba a la derecha. No se puede resolver recolocándola desde la plantilla: la
capa del logo **no se persiste** (`withoutLogo` la saca de todo lo que se serializa) y
`applyLogoToCanvas` la reconstruye desde cero al abrir la página y en cada cambio de tamaño.

Por eso `positionLogo` **deduce** la colocación de si el lienzo tiene un objeto con
`_nwRole === "band"` — la franja sí viaja en el `canvas_json`, así que sobrevive a recargar
sin guardar nada nuevo. Se lee la propiedad a pelo y no se importa `news-template.ts`, que
importa `logo.ts` y sería un ciclo.

**Y hubo que medir el logo.** `public/logo.png` es un lienzo de 500×500 en el que el faro
ocupa 197×324 descentrado, así que pedir 66 px al objeto dejaba el faro en 43 px: en la
primera prueba era una mancha ilegible en la esquina. `measureOpaqueBounds` mide una vez por
sesión la parte no transparente y escala y desplaza a partir de ella, de modo que los 66 px y
el margen de 48 px son los del dibujo. Se mide en vez de anotar los números a mano para que
siga siendo cierto lo que promete `logo.ts`: cambiar el logo es sustituir el archivo.

La sombra suave del logo se pone **siempre** en esta colocación en vez de solo sobre fotos
claras. Medir la luminancia de esa esquina es posible (el lienzo no está *tainted*, para eso
existe el proxy de imágenes) pero añade un caso que se puede equivocar, y una sombra suave
bajo una marca crema sobre foto oscura no se ve.

#### Las dos variantes, y la única combinación prohibida

|  | navy (por defecto) | crema |
|---|---|---|
| franja | `#0a2540` | `#fbf7f0` |
| titular, pie | `#fbf7f0` | `#0a2540` |
| chip | ámbar con texto navy | navy con texto crema |
| cifra | `#f4a825` | `#0a2540` |

La regla que las gobierna es que **ámbar y crema nunca se tocan** (sobre crema el ámbar se
queda en ~2.5:1), así que en la variante clara el ámbar desaparece del todo y su papel lo hace
el azul noche.

Cambiar de variante **recolorea lo que ya hay, no recompone**: recomponer volvería a pedir el
registro a Twenty y descartaría los retoques manuales sobre los textos, que es un precio
absurdo por cambiar dos colores. Como el modo de los eventos, la variante se deduce del
lienzo (`_nwVariant`).

#### El dato destacado

La cifra grande no existe como campo en Twenty —los titulares sí traen cifras, pero
extraerlas dejaría el número dos veces y la unidad habría que adivinarla—, así que la escribe
el operador en dos casillas del panel. Vacías, el bloque no se crea y el titular sube. Se leen
de vuelta del lienzo al abrir el panel, para no tener el mismo dato en dos sitios que puedan
contradecirse. Confirman al perder el foco o con **Enter**.

#### Dónde se engancha

- **`page-canvas.tsx` no cambia de comportamiento**: una noticia en blanco sigue recibiendo
  el titular como cuadro de texto suelto. Lo único nuevo es que ese titular va **marcado**
  (`_isRecordTitle`), y ahí está la razón de la marca: al pulsar "Aplicar plantilla" hay que
  retirarlo, o se quedaría flotando sobre la foto duplicando el titular que la plantilla
  pinta en la franja. Es una marca aparte de `_nwRole` a propósito —si no, `hasNewsTemplate`
  diría que hay plantilla en una página que solo tiene el titular suelto— y **lo que el
  operador añade a mano no lleva ninguna marca, así que no se toca nunca** (verificado: un
  texto propio sobrevive a aplicar la plantilla y se queda por encima de la franja).
- **Aplicar la plantilla es una acción del operador, así que deja una entrada de historial**
  (no se sella nada, al contrario que la composición automática de los eventos): un solo
  `Ctrl+Z` devuelve exactamente lo que había antes del clic.
- **La foto se re-encaja a la banda en los cuatro sitios donde puede volver a la página
  entera**: el refresco desde Twenty de cada apertura, `setCanvasSize`, `setBackgroundImageFit`
  (Cover/Contain) y `setBackground` (subir otra foto). Si falta cualquiera, la foto se mete
  por debajo de la franja — el mismo patrón de §9.18, otra vez.
- **`DEFAULT_CANVAS_SIZE.news` se quedó en 1080×1080** mientras la plantilla fue solo una
  opción entre otras. **Revertido en §9.29**: hoy una noticia nace en 1080×1350, igual que un
  evento. El formato se sigue cambiando desde el toolbar y la plantilla se re-maqueta sola.
- **`revertNewsTemplate`** es el botón de vuelta: borra lo marcado, devuelve la foto a cover
  de página completa, la marca a su esquina y el titular a un cuadro de texto — exactamente
  el estado con el que nace una noticia. Una entrada de historial, así que `Ctrl+Z` devuelve
  la plantilla.

#### Verificado contra el build de producción

`:8788` con CSP real (regla de §9.11/§10.3), con Playwright, leyendo el `canvas_json`
persistido por la API y mirando los PNG exportados, no solo lo que se ve en pantalla:

- **Al abrir una noticia no se compone nada**: foto + un solo cuadro de texto con el titular,
  a 1080×1080, como siempre. Aplicar → plantilla y el titular automático retirado (cero
  textos sueltos). Volver → el titular otra vez. Aplicar de nuevo → **sin duplicados**.
  `Ctrl+Z` deshace la aplicación entera de una vez.
- Cuatro noticias reales de distinta longitud: cero solapes (medidos par a par), `x = 64` en
  todos los bloques, margen inferior 48,0 px exacto y ningún bloque por encima del borde de la
  franja.
- Sin sección y sin foto (`0ac8e6b8`): el chip no se crea, el titular sube a ocupar su sitio y
  el lienzo queda en azul de marca en vez de blanco.
- Las dos variantes cambian franja, chip, titular, línea y pie a la vez.
- La cifra se pone y se quita: al quitarla el titular vuelve a subir (franja del 46,7 % al
  59,5 %) y los dos bloques desaparecen del `canvas_json`.
- Los tres formatos: 1080×1350 → 1080×1920 (franja al 62,0 %, titular a 82 px) → 1080×1080
  (franja al 49,4 %), con la foto re-encajada a cada banda y el margen inferior siempre en 48.
- Revertir deja foto 2400×1350 a cover + un `Textbox`, y `Ctrl+Z` devuelve la plantilla entera.
- Persistencia: con la plantilla aplicada y guardada, abrir dos veces da un `canvas_json`
  **idéntico**, con una sola franja, una sola foto y un solo titular, y sin `data:image`.
- Barlow Condensed 400 y 500 llegan a `loaded`.
- "Guardar en Twenty" completa y escribe en `imagenEditada` (`target=feed`); la escritura de
  prueba se revirtió a su valor anterior.
- Sin regresión: un evento abierto en paralelo mantiene su sección, su plantilla y su modo
  cartel (624×766, proporción 0.814, sin pisar la ficha) y no aparece ninguna marca `_nwRole`;
  un diseño normal sin CRM sigue con el logo arriba a la derecha y sin sección «Noticia».
- Sin errores de consola en ningún paso.

#### Límites conocidos

- **El rojo `#b3261e` queda sin usar** — el enum no tiene «Sucesos». Si algún día se añade, es
  una entrada en `SECTION_LABELS` y otra en la tabla de colores del chip.
- **«Mejorar foto»** (panel Bg) sigue disponible con la plantilla puesta y añadiría velo y
  filtros a la fotografía, que es justo lo que este diseño prohíbe. No se bloquea —es decisión
  del operador— pero conviene saberlo.
- **Re-encajar la foto a la banda descarta un reencuadre manual** al cambiar de formato, igual
  que ya ocurría con el fondo de página completa: ese encuadre describía una banda que ya no
  existe.
- **`@elfarodealicante` es una constante del código**, no un campo del CRM; el cuadro de texto
  es editable en el lienzo como cualquier otro.

## 10. Fase 3 — Seguridad y hardening (completa, nivel app)

Cubre el checklist de `PLAN-ORIGINAL.md` §5/§6 que depende solo del código de la app (no del
despliegue — eso es Fase 4: Traefik, VPN/allowlist de IP, contenedor no-root, red de
Dokploy). Todo lo de abajo está en [`src/server/index.ts`](../src/server/index.ts) y
[`src/server/auth.ts`](../src/server/auth.ts) (nuevo), verificado con `curl` contra el
servidor real (no solo lectura de código).

### 10.1 Auth en toda la app (no solo `/api/*`)

`src/server/auth.ts` expone `editorAuth()`: envuelve `basicAuth` de Hono
(`hono/basic-auth`) con credenciales de `EDITOR_USER`/`EDITOR_PASSWORD` (env). **El
servidor lanza un error al arrancar si faltan** — no hay modo "sin auth" accidental.

En `index.ts`, montado como middleware sobre `*` (toda ruta, no solo `/api/*` —
ampliado durante la Fase 4 tras probar en el panel real de Dokploy que configurar un
middleware de Basic Auth propio en Traefik era frágil/dependiente de la versión exacta
del panel; ver §11.4 y el razonamiento ahí):

```ts
const requireAuth = editorAuth();
app.use("*", async (c, next) => {
  if (c.req.method === "GET" && c.req.path.startsWith("/api/uploads/")) return next();
  if (c.req.method === "GET" && c.req.path === "/api/health") return next();
  return requireAuth(c, next);
});
```

**Dos excepciones, obligatorias:**
- `GET /api/uploads/:filename` — es la URL que Twenty necesita leer sin credenciales
  para "Imagen Editada" (requisito del §9.2, no negociable).
- `GET /api/health` — lo consulta el `HEALTHCHECK` de Docker/Dokploy, no un operador (ver
  §11.4: confirmado con `docker inspect` que sigue en estado `healthy` con toda la app
  detrás de auth, porque ese healthcheck pega directo al contenedor, no pasa por Traefik).

Nada más queda abierto: ni el HTML/JS/CSS de la SPA compilada (`dist/`, servida por
`serveStatic` en `serve.ts`), ni `GET /api/designs`, ni `/api/news/:id`, ni
`/api/news/:id/image` (la imagen de origen — el navegador del operador ya tiene las
credenciales cacheadas de la primera llamada, así que la carga en canvas funciona sola),
ni `publish-image`.

**Por qué Basic Auth y no una sesión propia:** un solo operador, sin roles, sin
necesidad de logout — Basic Auth resuelve esto con cero código de sesión/cookies.
`EDITOR_PASSWORD` no es una contraseña memorizable: es un secreto aleatorio largo (24
caracteres, generado con `crypto.randomBytes`), funciona en la práctica como una API key
entregada vía el prompt nativo de Basic Auth del navegador — sin necesidad de inventar un
esquema de header/query-param propio, que además sería más frágil (una API key en la URL
queda en logs de acceso y en el historial del navegador; Basic Auth no expone
credenciales en la URL). El navegador cachea las credenciales **por origen** tras el
primer 401 y las reenvía sola en todas las requests siguientes al mismo origen (`fetch`,
`<img src>`, lo que sea) — no hace falta ningún tratamiento especial para que el canvas
cargue imágenes vía `<img>` después del primer login. Verificado con `curl` (contra el
proceso local y contra el contenedor Docker real, ver §11.1): sin credenciales → `401` en
cualquier ruta (incluida la raíz `/` y los assets `/assets/*.js`); con
`-u admin:<pass>` → `200`; con credenciales incorrectas → `401`; `GET
/api/uploads/<inexistente>` y `GET /api/health` sin credenciales → responden igual que
con auth (no `401`, confirma que quedaron públicas). En dev, el proxy de Vite
(`vite.config.ts`, `/api → :8787`) reenvía cabeceras y status transparentemente — pero
ojo: en dev el HTML/JS de la SPA lo sirve **Vite** en `:5173` directamente (sin pasar por
este middleware, que vive en el backend `:8787`), así que la protección de "toda la app"
solo es real en producción (`pnpm run build && pnpm run start`, o el contenedor Docker).
En dev, la SPA en sí no está protegida — solo lo está una vez desplegada.

Credenciales en `.env` (`EDITOR_USER=admin`, `EDITOR_PASSWORD=<generada
aleatoriamente>`) — **cámbialas** por unas propias cuando quieras, solo hace falta
reiniciar el server. `.env.example` documenta ambas variables sin valores reales.

### 10.2 Saneado de subidas

`POST /api/uploads` y `POST /api/news/:id/publish-image` (`src/server/index.ts`):

- **SVG fuera de la whitelist** — ya no se acepta (`allowed = new Set(["png", "jpg",
  "jpeg", "gif", "webp"])`, sin `"svg"`). Era el vector de XSS más probable señalado en
  `PLAN-ORIGINAL.md` §7; no hacía falta como formato de entrada porque todo lo que llega al canvas
  se rasteriza al exportar. Verificado: subir un `.svg` con Basic Auth válido →
  `400 Unsupported file type`.
- **Límite de tamaño**: `MAX_UPLOAD_BYTES = 15 MB` en ambos endpoints → `413` si se
  excede.
- **Cabeceras al servir** (`GET /api/uploads/:filename`): `Content-Disposition: inline;
  filename="..."` (nombre saneado, sin comillas/backslashes) + `X-Content-Type-Options:
  nosniff`, para que el navegador nunca intente reinterpretar el contenido como otro tipo
  MIME. Verificado con `curl -D -`.
- `uploads.ts` no cambió — su `sanitize()` (whitelist de caracteres en el nombre al leer)
  ya era razonable; el nombre al escribir sigue siendo generado por el servidor
  (timestamp + random), nunca el `filename` que manda el cliente.

### 10.3 Cabeceras de seguridad / CSP

Middleware global (`app.use("*", ...)` en `index.ts`, antes de todo lo demás) que añade a
**toda** respuesta (incluida la SPA servida por `serveStatic` en producción):

```
Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:;
  style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:;
  font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
```

Notas de diseño:
- `style-src 'unsafe-inline'` hace falta porque Fabric.js manipula `style` inline del
  contenedor del canvas; sin esto se rompería el editor. `script-src` se queda estricto
  (`'self'`, sin `unsafe-inline`/`eval`) porque el build de producción de Vite no necesita
  ninguno de los dos.
- `frame-ancestors 'none'`: hoy el punto de entrada es pestaña nueva (`?recordId=`, ver
  §9.7), no iframe embebido en Twenty. Si en algún momento se decide embeber por iframe
  (`PLAN-ORIGINAL.md` §8 decisión #2), esta cabecera hay que cambiarla al origen exacto de Twenty
  — dejarla en `'none'` bloquearía el iframe.
- En dev, esta cabecera solo viaja en las respuestas JSON del backend (`:8787`); el HTML
  que el navegador realmente renderiza en dev lo sirve Vite en `:5173` directamente, sin
  pasar por este middleware. La cabecera cobra efecto real sobre el documento cuando se
  compila y se sirve con `pnpm run build && pnpm run start` (Hono sirviendo `dist/`).
  **⚠️ Consecuencia práctica, aprendida por las malas (§9.11): en dev NO se prueba la
  CSP.** Un `fetch()` sobre un `data:` URL (bloqueado por `connect-src`) pasó
  desapercibido en varias rondas de verificación con Playwright contra `:5173` y solo
  apareció ya desplegado, como un `Failed to fetch` sin traza en los logs del servidor.
  Cualquier cambio que pueda depender de la CSP — `fetch`, workers, blobs, estilos o
  scripts inline — hay que verificarlo contra `pnpm run build && pnpm run start` en
  `:8787`.

### 10.4 Qué queda fuera de Fase 3 (a propósito)

Todo lo que depende del **despliegue**, no del código de la app, queda para la Fase 4 tal
como lo separa `PLAN-ORIGINAL.md` §5:
- Traefik de Dokploy con middleware de auth/allowlist de IP, o VPN/red interna en vez de
  dominio público.
- Contenedor no-root, sin acceso a los volúmenes/DB de Twenty.
- `X-Forwarded-Proto/Host` (trust proxy) detrás de Traefik.
- `pnpm audit`/Renovate (`PLAN-ORIGINAL.md` §6) — sigue pendiente, sin cambios desde §6 de este
  documento (el ruido sigue viniendo de `fabric` → `jsdom`, no explotable en runtime tal
  como se despliega).

## 11. Fase 4 — Despliegue en el VPS con Dokploy

Decisiones del usuario para esta fase: acceso por **dominio público** (Twenty corre en
**el mismo VPS/Dokploy** que el editor, así que las llamadas editor→Twenty pueden
optimizarse a red interna de Docker más adelante, ver §11.5). El plan inicial era sumar
un segundo Basic Auth en Traefik sobre el de la app; se descartó por frágil de configurar
en este panel concreto y se resolvió ampliando el Basic Auth de la app a toda la web, no
solo `/api/*` — ver §10.1 y §11.4 para el razonamiento completo.

### 11.1 Imagen (`Dockerfile`, nuevo)

Build multi-stage, verificado localmente con `docker build` + `docker run` (no solo
lectura del Dockerfile):

- **Etapa `build`**: `node:24-slim`, `pnpm install --frozen-lockfile` (con
  devDependencies, hace falta `vite` para el build) + `pnpm run build` → `dist/`. El
  cliente no necesita ninguna variable de entorno en build time (todo lo que llama a la
  API usa rutas relativas `/api/...`, nunca `import.meta.env.VITE_*` — confirmado por
  grep, cero resultados).
- **Etapa `runtime`**: `node:24-slim` de nuevo (imagen limpia, sin herramientas de
  build), `pnpm install --prod --frozen-lockfile` (solo `dependencies`, sin `vite`/
  `typescript`), copia `dist/` y `src/server/` (el backend sigue corriendo con `tsx`
  directamente sobre `.ts`, igual que en dev — no hay paso de compilación propio para el
  servidor, ver §2). Usuario no-root `editor` (`groupadd`/`useradd
  --system`), sin acceso a nada fuera de `/app` y `/data`. `HEALTHCHECK` nativo de Docker
  contra `GET /api/health`.
- **`node:sqlite`** no necesita compilación nativa (ver §1), así que ninguna etapa
  necesita `python3`/`make`/`g++` — la imagen se queda pequeña y sin toolchain de build
  en el runtime.
- **`tsx` se movió de `devDependencies` a `dependencies`** en `package.json` (con su
  `pnpm-lock.yaml` actualizado): es una dependencia de **ejecución** real (`pnpm run
  start` la necesita en producción), estaba mal clasificada.
- **Gotcha encontrado y arreglado**: la primera build falló en la etapa `runtime` con
  `[ERR_PNPM_IGNORED_BUILDS] canvas@2.11.2, esbuild@0.25.12, esbuild@0.27.7` — la etapa
  runtime copiaba `package.json`+`pnpm-lock.yaml` pero **no** `pnpm-workspace.yaml`
  (donde vive `allowBuilds`, ver §2), así que pnpm no sabía qué scripts de build tenía
  aprobados el usuario. Arreglado copiando también `pnpm-workspace.yaml` en esa etapa.

### 11.2 Volúmenes: un único mount en `/data`

`src/server/db.ts` ya soportaba `DB_PATH` por env (heredado de antes); se añadió el
mismo patrón a `src/server/uploads.ts` (`UPLOADS_DIR` por env, antes hardcodeado a una
ruta relativa al código fuente). El `Dockerfile` fija por defecto:

```
DB_PATH=/data/data.db
UPLOADS_DIR=/data/uploads
```

**En Dokploy: monta un único volumen en `/data`** (persiste `data.db` +
`data.db-wal`/`-shm` + `uploads/` juntos). Sin este volumen, cada redeploy borra todos
los diseños guardados y las imágenes subidas — es el paso más fácil de olvidar y el más
caro de olvidar.

### 11.3 Variables de entorno a definir en el editor de Environment de Dokploy

**No crear un `.env` a mano en el servidor** — Dokploy inyecta estas variables
directamente en el proceso del contenedor (confirmado: el `CMD` del Dockerfile usa
`tsx --env-file-if-exists=.env`, que tolera la ausencia del fichero — verificado en el
`docker run` de prueba, log: `.env not found. Continuing without it.`, y el servidor
arrancó igualmente leyendo las env vars del propio proceso).

| Variable | Valor |
|---|---|
| `TWENTY_API_URL` | `https://crm.elfarodealicante.com` (o el nombre de servicio interno si se aplica §11.5) |
| `TWENTY_TOKEN` | el token real (nunca en el cliente, ya se cumple) |
| `PUBLIC_BASE_URL` | `https://<dominio-real-del-editor>` (Fase 4 — hoy en local es `http://localhost:8787`) |
| `EDITOR_USER` / `EDITOR_PASSWORD` | credenciales del Basic Auth de la app (Fase 3/4) — protege **toda** la app, no solo `/api/*` (ver §10.1/§11.4); `EDITOR_PASSWORD` debe ser un secreto largo generado, no una contraseña memorizable |

`DB_PATH`, `UPLOADS_DIR` y `PORT` **no hace falta definirlas** — el `Dockerfile` ya las
fija a los valores correctos (`/data/...`, `8787`); solo tocarlas si se cambia el layout
de volúmenes.

### 11.4 Dominio y Traefik

- Asignar dominio en Dokploy → Traefik gestiona TLS con Let's Encrypt automáticamente,
  sin certificados a mano.
- **Middleware de Basic Auth en Traefik: decidido que NO hace falta, ampliamos el auth de
  la app en su lugar.** El plan original (decisión inicial del usuario) era añadir un
  segundo Basic Auth en el middleware de dominio de Traefik, además del de la app
  (Fase 3). En la práctica, el panel de Dokploy de este despliegue solo permite
  referenciar middlewares ya definidos en un fichero de config dinámica de Traefik
  (`Domains → Middlewares` acepta texto tipo `nombre@file`, no un formulario con
  usuario/contraseña) — hay que editar esa config en una sección aparte del dashboard
  (a nivel de servidor, no de esta Application), generar el hash `apr1` a mano, etc. Se
  consideró demasiado fràgil/dependiente de la versión exacta del panel para ser un
  requisito de seguridad real. **Solución adoptada:** el middleware de auth de la app
  (§10.1) se amplió de `/api/*` a `*` — protege también el HTML/JS de la SPA, no solo la
  API. Con `EDITOR_PASSWORD` como secreto aleatorio largo (no una contraseña
  memorizable), este único middleware ya cubre el requisito de "nada accesible sin
  credencial" de `PLAN-ORIGINAL.md` §6 sin depender de nada de Traefik. **El campo `Middlewares`
  del dominio en Dokploy se puede dejar vacío.** Si más adelante se quiere esa segunda
  capa igualmente (defensa en profundidad extra), sigue siendo válida — solo que ya no es
  necesaria para estar seguro.
- **Health check en Dokploy**: configurar `GET /api/health` como ruta de health check,
  puerto `8787` — responde `200 {"ok":true}` sin auth de app. **No hace falta excluirla
  de nada en Traefik**: verificado con `docker inspect` sobre el contenedor real (toda la
  app ya detrás de auth) que el `HEALTHCHECK` de Docker sigue en estado `healthy` — pega
  directo al contenedor por su IP/puerto interno, no pasa por el dominio público ni por
  Traefik, así que un eventual Basic Auth a nivel de dominio no lo afectaría de todas
  formas.
- **Límite de memoria**: fijar un límite modesto en los recursos de la Application en
  Dokploy (p. ej. 512 MB) — es una app ligera (sin render en servidor, sin `jsdom`/
  `canvas` en el bundle de runtime), y el VPS ya tiene Twenty + n8n usando memoria.
- **Backup del volumen** `/data`: opcional (`PLAN-ORIGINAL.md` §5) — los borradores son de bajo
  valor, pero es gratis activarlo si Dokploy lo soporta para ese volumen.

### 11.5 Red interna hacia Twenty (mismo VPS — optimización, no bloqueante)

Como Twenty corre en el mismo Dokploy, las llamadas `editor → Twenty` (en
`src/server/twenty.ts`, hoy contra `https://crm.elfarodealicante.com`) **pueden**
enrutarse por la red interna de Docker en vez de salir a Internet y volver a entrar —
evita que el token de Twenty viaje por fuera del host. Para activarlo:

1. Confirmar en Dokploy el **nombre de servicio interno** del contenedor de Twenty
   (Dokploy → la Application de Twenty → detalles del servicio; suele ser algo con el
   patrón `<nombre-app>-<hash>` en `dokploy-network`) y su puerto interno.
2. Si el editor y Twenty están en la **misma red compartida** (`dokploy-network` — el
   caso normal salvo que se use Isolated Deployments), cambiar `TWENTY_API_URL` a
   `http://<nombre-de-servicio-interno>:<puerto>` en vez del dominio público.
3. Si se usa **Isolated Deployments** (cada Application en su propia red por defecto),
   hay que compartir red a propósito entre el editor y Twenty desde la configuración de
   red de Dokploy — si no, el nombre de servicio interno no resuelve y esto no
   funcionará (`PLAN-ORIGINAL.md` §5/§7 ya avisaba de esto).

No es bloqueante para el primer despliegue: `TWENTY_API_URL=https://crm.elfarodealicante.com`
tal cual (como ya funciona hoy en local) sigue siendo válido — es solo más tráfico
saliendo/entrando del host del que hace falta. Aplicar este cambio cuando se tenga
acceso real al panel de Dokploy para confirmar el nombre de servicio exacto — no se
puede adivinar desde aquí.

### 11.6 Qué no se implementó (a propósito) y por qué

- **`X-Forwarded-Proto`/`X-Forwarded-Host` ("trust proxy")**: `PLAN-ORIGINAL.md` §7 avisaba de
  esto para cuando hay un proxy (Traefik) delante, pero se revisó el código
  (`src/server/index.ts`, `serve.ts`) y **ninguna ruta construye URLs a partir de
  cabeceras de la request** — la única URL pública que se construye
  (`publish-image` → `imagenEditada`) usa siempre `PUBLIC_BASE_URL` explícito por env
  (§9.6), nunca `Host`/`X-Forwarded-*`. No hay nada que "confiar" porque no se lee esa
  cabecera en ningún sitio; se deja anotado por si en el futuro se añade código que sí
  la necesite.
- **Contenedor sin acceso a los volúmenes/DB de Twenty**: no requiere código — el
  contenedor del editor simplemente no monta ningún volumen de Twenty (`docker run`/
  Dokploy solo le da el volumen `/data` propio, ver §11.2). Nada que hacer más allá de
  no montarlo por error.
- **`docker-compose.yml`**: no se añadió — `PLAN-ORIGINAL.md` §4/§9 pide desplegar como
  **Application** (build por Dockerfile) en Dokploy, no como stack de Compose.

### 9.29 Franja translúcida, portrait por defecto y muestras de color

> **Superado en parte por §9.30**: la franja translúcida que describe esta sección duró un
> día. El usuario la vio y pidió quitar el color del todo —"la imagen difuminada sin más, sin
> azul ni nada por el estilo"— así que el bloque de color desapareció y la legibilidad se
> resolvió de otra manera. Lo que **sigue vigente** de aquí: el formato portrait por defecto,
> las muestras de color de los selectores, el chip a 30 px y la mecánica de la capa `glass`
> (cómo se construye, por qué es síncrona y por qué necesita `_srcUrl`). Lo que **ya no**: la
> opacidad de la franja y su deslizador, el `Palette.band`, y la geometría del cristal, que en
> §9.30 pasa a ser la misma que la de la foto.

Tres peticiones sobre lo que dejó §9.28.

#### El formato por defecto pasa a 1080×1350

`DEFAULT_CANVAS_SIZE.news` y el `POST /api/designs` del diseño en blanco (y el `DEFAULT` de
[`schema.sql`](../src/server/schema.sql), que solo importa en una base nueva). §9.28 había dejado
el cuadrado a propósito, argumentando que la plantilla no se aplica sola; el usuario prefiere
lo contrario, y el 4:5 es el formato que más pantalla ocupa en el feed. **Solo afecta a
diseños nuevos**: los borradores ya guardados conservan su tamaño (verificado).

#### La franja deja de ser opaca: cristal esmerilado

El bloque de color donde vive el titular ahora deja ver la foto por detrás, desenfocada. Esto
tumba la premisa con la que se escribió §9.28 —«el texto vive en su propia franja opaca, así
que la fotografía se queda intacta»— pero **no** la regla que la sostenía: la fotografía sigue
sin filtros ni velos. Lo que se desenfoca es **una copia suya**, no ella.

**La capa `glass`** (`_nwRole: "glass"`, en
[`lib/news-template.ts`](../src/client/lib/news-template.ts)) es una segunda imagen con el mismo
bitmap, un filtro `Blur(0.3)` —el mismo valor con el que la plantilla de eventos difumina el
fondo de su modo cartel— y un `clipPath` del tamaño exacto de la franja.

- **Se construye síncrona, desde `_originalElement`, no con `clone()`.** El cartel de los
  eventos usa `clone()`, que es asíncrono, y por eso `refreshPosterImage` tiene que llamarse a
  mano desde `page-canvas.tsx`. Aquí no: al ser síncrona cabe **dentro de `layout()`**, y
  `layout()` es el punto por el que ya pasan las cinco rutas que mueven la franja o cambian la
  foto (composición, `relayoutNewsTemplate` desde el refresco de Twenty, `setCanvasSize`,
  Cover/Contain y subir otra foto). Cero sitios nuevos que acordarse de tocar — que es
  exactamente el error que §9.18 costó encontrar cuatro veces.
- **`_srcUrl` es obligatorio.** Construir una `FabricImage` desde un elemento hace que
  `getSrc()` incruste el bitmap entero en base64 al serializar; el override de
  [`background.ts`](../src/client/lib/background.ts) devuelve la URL solo si esa propiedad está
  puesta. Verificado: el `canvas_json` con plantilla son 7.791 bytes y no contiene `data:image`.
- **`_nwRole` hay que registrarlo también en `fabric.FabricImage`**, y el orden importa:
  `background.ts` *sobrescribe* `FabricImage.customProperties` con un array literal, así que el
  bucle de `news-template.ts` tiene que evaluarse después — lo garantiza el `import` de
  `background.ts` que ya había arriba (un módulo importado se evalúa antes que quien lo importa).
- **Geometría: misma escala y mismo `left` que la foto, anclada al borde inferior.** Así la
  franja enseña la continuación de la misma fotografía, al mismo zoom y encuadre, en vez de un
  recorte a otra escala que se leería como una segunda imagen. `fitPhotoToBand` deja siempre la
  foto con al menos el alto de la banda superior, que es mayor que el de la franja, así que
  cubre; hay un `max` para el caso degenerado.
- **Solo se re-filtra cuando cambia la foto.** Desenfocar un bitmap de 4096 px es lo caro de
  todo esto y mover la franja no lo necesita: si el `_srcUrl` coincide, se recolocan escala,
  posición y recorte y nada más.
- **Sin foto no hay cristal**: se elimina, en vez de dejar congelada la última imagen que hubo.

Además, el *fallback legacy* de `findBackgroundImage` (el que cubre los diseños guardados antes
de que el marcador se serializara) ahora **ignora las imágenes de plantilla** (`_nwRole` o
`_tplRole`). Sin eso podría devolver el cristal —o el cartel de un evento— y el refresco desde
Twenty sustituiría esa imagen en lugar de la fotografía.

**La opacidad es un deslizador del panel «Noticia»**, no una constante: 82 % por defecto en
navy y 86 % en crema. La variante clara necesita más cuerpo porque debajo hay una fotografía
que normalmente es más oscura que el crema. Como el modo y la variante, **se deduce del
lienzo** (del alfa del relleno de la franja, con el mismo `match` de `rgba(...)` que usa
`readScrim`) en vez de guardarse aparte. `applyNewsVariant` la conserva al cambiar de variante
—mismo criterio que `setScrim` con el tono del velo (§9.27)— salvo que siguiera en el valor por
defecto de la que deja, en cuyo caso adopta el de la nueva. Arrastrar el control repinta en
vivo; el historial y el guardado solo se escriben al soltar (`commit`).

**El chip baja de 38 a 30 px** (y sus márgenes con él): a 38 competía con el titular.

#### Muestras de color en los ocho selectores

[`lib/palette.ts`](../src/client/lib/palette.ts) (nuevo) concentra los colores de marca —que
estaban duplicados como constantes locales en las dos plantillas— y añade la lista de muestras.
[`components/color-field.tsx`](../src/client/components/color-field.tsx) (nuevo) sustituye el
bloque `input[type=color]` + campo hexadecimal repetido ocho veces y le cuelga la fila de
muestras: azul noche, ámbar, crema, blanco, negro y tres colores de marcado con la saturación
apagada del navy —rojo `#b3261e` (el que §9.28 dejó sin usar al no existir la sección
«Sucesos»), verde `#1e7d4f` y azul `#2f6d9e`.

Las muestras hacen **`preventDefault` en `onMouseDown` siempre**, lo pase o no el llamante: sin
eso, pulsar una saca al `Textbox` de edición y el color se aplicaría al cuadro entero en vez de
a la palabra seleccionada (§9.21). La primera fila de `BG_COLORS` del panel Bg son ahora los
colores de marca.

#### Verificado contra el build de producción

`pnpm run build` + `pnpm run start` en `:8788` con la CSP real (regla de §9.11/§10.3), con
Playwright, leyendo el `canvas_json` persistido por la API y midiendo píxeles del lienzo. Sobre
una copia aparte de la base de datos, no la del repo; **ninguna prueba escribió en Twenty**.

- **Portrait**: una noticia nueva nace en 1080×1350.
- **Cristal**: un solo objeto `glass` con `filters:[{Blur,0.3}]`, `clipPath` exactamente igual a
  la franja (`top=816 h=534`), misma escala que la foto (1.2089) y sin `data:image` en el JSON.
  La franja se pinta con `rgba(10,37,64,0.82)`.
- **La foto de arriba NO se contamina** (era el riesgo de compartir `_originalElement`): energía
  de bordes 13,23 en la zona alta de la foto frente a 0,55 en la franja limpia; y la franja mide
  55,2 de luminancia frente a los 33,2 del navy puro, o sea que la foto **sí** se ve a través.
- **Los tres formatos** (1350 → 1920 → 1080 → 1350): un solo cristal, siempre recortado a la
  franja vigente, foto reencajada, margen inferior de 48,0 px exacto, cero solapes medidos par a
  par, y volver al formato de partida reproduce la maqueta original.
- **Opacidad y variante**: el panel lee el 82 % del lienzo; bajar al 60 % deja
  `rgba(10,37,64,0.6)`; pasar a Crema lo conserva (`rgba(251,247,240,0.6)`); desde el valor por
  defecto, cambiar de variante sí adopta el nuevo (0.82 ↔ 0.86).
- **Ciclo completo**: aplicar → rehacer → volver al diseño normal, sin duplicados y sin tocar un
  texto añadido a mano. Un solo `Ctrl+Z` (o el botón) quita la plantilla entera, cristal
  incluido, y rehacer la devuelve.
- **Persistencia**: dos aperturas seguidas dan un `canvas_json` **idéntico** (una franja, un
  cristal, un titular, una foto). Exportación 2160×2700.
- **Muestra sobre una palabra**: con «tormentas» seleccionada dentro del titular, la muestra
  ámbar deja `styles:[{start:4,end:13,{fill:"#f4a825"}}]` y el `fill` del cuadro intacto.
- **Casos límite**: sin foto ni sección, no se crea cristal ni chip, el lienzo queda en azul de
  marca y la franja en el 62,0 %.
- **Sin regresión**: un evento abierto en paralelo conserva sus `_tplRole`, su velo y su tema, y
  no aparece ni un `_nwRole` en su lienzo.
- Cero errores de consola en todos los pasos.

#### Límites conocidos

- **El cristal duplica el bitmap de la foto en memoria** mientras la plantilla está puesta (el
  original y su copia desenfocada). Ambos van reducidos a 4096 px como mucho (§9.18), así que en
  la práctica es asumible, pero es el coste de este diseño frente a la franja opaca.
- **Con la opacidad muy baja** (el suelo del deslizador es el 50 %) el titular puede perder
  contraste sobre una foto clara. Es decisión del operador; el suelo existe para que no se pueda
  dejar ilegible del todo.
- Sigue vigente lo que §9.28 anotaba de **«Mejorar foto»**: añadiría velo y filtros a la
  fotografía, que es justo lo que este diseño evita al desenfocar solo la copia.


### 9.30 Sin corte y sin color: una sola foto, difuminada hacia abajo

> **Al día**, incluido el degradado: §9.33 lo sustituyó por un corte recto y §9.34 lo devolvió
> aquí un rato después. Lo único que ha cambiado desde entonces es el cuerpo del titular, que
> ya no es un rango sino un valor fijo (70 px, §9.33/§9.34).

> **Corregido en §9.31**: el desenfoque por defecto pasó de 0.45 a **0.20**, la fotografía deja
> de ser un objeto suelto mientras la plantilla está puesta, y la máscara se desborda de la
> página. Todo lo demás de esta sección sigue vigente.

Petición del usuario sobre la franja translúcida de §9.29: «que no parezca que haya un corte,
quiero la imagen difuminada sin más, sin color azul ni nada por el estilo, y que halles la
manera entonces de que las letras resalten».

Son dos problemas encadenados, y el segundo solo existe por culpa de resolver el primero.

#### Por qué había un corte, y qué lo quita

En §9.29 la copia desenfocada era **otro recorte de la misma foto**: la original se encajaba
contra la banda superior y el cristal se anclaba al borde inferior. Aunque las dos usaran la
misma escala, enseñaban trozos distintos de la fotografía, así que en el borde se veía un
salto — y encima el rectángulo de color remataba la línea.

Ahora hay **una sola imagen a página completa**, y el cristal tiene *exactamente su misma
transformación*: misma escala, mismo `left`, mismo `top`. Encima de cada píxel de la foto está
el mismo píxel, solo que desenfocado. Lo único que los separa es la máscara.

**La máscara es una imagen, y ahí está el truco.** Fabric dibuja un `clipPath` con
`drawObject(ctx, forClipping = true)`, y ese método **fuerza el relleno a negro opaco**
(`_setClippingProperties`), de modo que un degradado en el `fill` de un `Rect` se pierde y la
máscara sale opaca de borde a borde — un corte otra vez. Una `FabricImage`, en cambio, se pinta
con `drawImage` y **conserva el alfa de sus propios píxeles**; y como el recorte se aplica con
`globalCompositeOperation = 'destination-in'`, ese alfa se traduce en transparencia real. Así
que `fadeMask` genera un canvas de 1×512 con un degradado vertical de alfa y lo usa de
`clipPath`: el desenfoque no *empieza* en ninguna línea, va apareciendo a lo largo de 135 px
(el 10 % de la altura, `FADE_RATIO`) mezclándose con la foto nítida que tiene debajo.

Medido sobre los píxeles pintados, la energía de bordes por fila baja de forma continua
(12,6 → 5,2 → 4,6 → 1,2) en vez de caer de golpe. El único salto brusco que queda en toda la
página está dentro del titular, que es texto.

**Consecuencia en el encuadre**: la foto pasa de encajarse contra la banda superior a
`fitPhotoToPage` (cover de la página entera, con el mismo `PHOTO_ANCHOR = 0.25` que salva las
cabezas). Está más recortada que antes; es el precio de que la mitad de abajo sea la
continuación real de la de arriba y no un segundo encuadre.

#### Y entonces, ¿qué hace legible el titular?

Sin bloque de color, tres cosas a la vez, y ninguna de ellas es un velo:

1. **El desenfoque, que es la principal.** Lo que estorba a la lectura no es el brillo del
   fondo sino su **detalle**; un desenfoque fuerte lo elimina sin tocar el color de la foto. El
   valor por defecto sube de 0.3 a **0.45** y el deslizador del panel llega a 0.8.
2. **El peso de la letra.** Barlow Condensed solo tenía 400 y 500 autoalojados; se añadió el
   **600** (`public/fonts/Barlow-Condensed/600.woff2`, subset latin, mismo camino que las 38
   caras anteriores) y el titular y la cifra pasan a usarlo. A 500 el titular se deshacía sobre
   cualquier fondo con textura.
3. **Una sombra bajo la tinta** (`inkShadow`), proporcional al cuerpo. El chip es la excepción:
   va sobre su propia píldora opaca y una sombra ahí solo le ensuciaría el borde.

**La tinta la elige la propia fotografía.** `chooseInk` mide la luminancia media del bitmap
original —no del cristal: el desenfoque no cambia la media, y el original está disponible
siempre— en la franja que cae bajo el texto, a resolución mínima (un `drawImage` a 24×12).
Por encima de 165 pasa a tinta oscura. **El umbral está alto a propósito porque las dos tintas
no son simétricas**: la crema con sombra oscura aguanta un fondo medio mucho mejor que el azul
noche con halo claro. Leer píxeles exige que el lienzo no esté *tainted*, cosa que se cumple
porque la foto llega por el proxy (§9.3); si aun así lanzara, se cae a tinta clara.

En cuanto el operador toca los botones de tinta, manda él — también al rehacer la plantilla.

#### Lo que cambia de nombre sin cambiar de clave

- Las variantes siguen llamándose `navy` y `cream` en el `canvas_json` (están grabadas en los
  borradores guardados) pero ya no son "franja azul / franja crema": son **tinta clara** y
  **tinta oscura**, y así las llama el panel. Lo que cambian es de qué lado está el contraste,
  igual que los dos temas de la plantilla de eventos (§9.27).
- El rol `band` sobrevive **sin pintar nada** (`rgba(0,0,0,0)`): es el ancla de la maquetación y
  la señal por la que `logo.ts` coloca la marca arriba a la izquierda. Se fuerza transparente en
  cada pasada de `layout`, y eso es lo que **migra solos a los borradores** guardados cuando la
  franja sí era un bloque de color (verificado devolviendo un diseño a mano al formato anterior:
  al reabrirlo, franja transparente, cristal reconstruido y foto a página completa).
- El deslizador del panel deja de ser "Opacidad de la franja" y pasa a ser **"Desenfoque del
  fondo"**. Y ya no se aplica durante el arrastre sino **al soltar**: recolorear un rectángulo
  era barato, volver a filtrar el bitmap entero no lo es — el mismo criterio que los
  deslizadores de efectos del panel Bg (§9.14).
- Las opacidades de la tinta suben (0.72/0.22/0.68 → **0.9/0.45/0.88**). Las de la guía se
  eligieron contra un bloque de color liso; sobre una fotografía, aunque esté desenfocada, un
  texto al 68 % se deshace.

#### Una excepción a la regla de "nada de `data:image` en el JSON"

La máscara es un canvas generado, así que Fabric la serializa como data URL dentro de
`glass.clipPath`. Son **222 bytes** (un PNG de 1×512 en escala de grises) sobre un `canvas_json`
de 7,3 KB, y a cambio la máscara sobrevive a la recarga tal cual, sin un parpadeo sin recortar
entre `loadFromJSON` y el primer re-maquetado. Es la única data URL del documento: la foto y el
cristal siguen apuntando los dos a la URL del proxy.

#### Verificado contra el build de producción

`pnpm run build` + `pnpm run start` en `:8788` con la CSP real (regla de §9.11/§10.3), con
Playwright, sobre una copia aparte de la base de datos. **Ninguna prueba escribió en Twenty.**

- **Sin costura**: perfil de nitidez fila a fila continuo a través de toda la transición; el
  mayor salto de la página cae dentro del titular. Comprobado en dos fotos de carácter opuesto
  (un interior de estadio y un eclipse).
- **Foto y cristal alineados** (`scaleX`, `left` y `top` idénticos) y la foto cubriendo la
  página entera, en los tres formatos.
- **Legibilidad medida, no supuesta**: contraste del trazo del titular contra su fondo
  inmediato en cuatro noticias reales — **7,3 / 14,4 / 14,4 / 18,3 : 1**, todas por encima del
  4,5:1 de WCAG AA. La más ajustada es la de fondo más claro, y aun así sobra.
- **Tinta**: las cuatro eligieron clara sola; forzando la oscura, el titular pasa a azul noche
  con halo crema (`offsetY 0`) y el chip se invierte, todo a la vez.
- **Desenfoque**: el panel lee 0.45 del lienzo, subirlo al 75 % deja un solo cristal con
  `Blur(0.75)`, y volver a 0.45 lo reconstruye.
- **Los tres formatos** (1350 → 1920 → 1080 → 1350): máscara recolocada, foto reencajada,
  margen inferior de 48,0 px exacto, y volver al de partida reproduce la maqueta original.
- **Migración** de un borrador devuelto a mano al formato de §9.29, **ciclo** aplicar → rehacer
  → volver al diseño normal sin duplicados y sin tocar un texto añadido a mano, **undo/redo** de
  la plantilla entera de una vez, **persistencia** idéntica entre dos aperturas, exportación
  **2160×2700**, y **Barlow Condensed 400/500/600** los tres en `loaded`.
- **Sin foto**: no se crea cristal ni chip, el lienzo queda en azul de marca y el titular sale
  en crema a peso 600 con su sombra.
- **Sin regresión**: un evento conserva sus `_tplRole`, su velo y su tema, y no aparece ni un
  `_nwRole` en su lienzo.
- Cero errores de consola en todos los pasos.

#### Límites conocidos

- **El encuadre de la foto está más cerrado** que en §9.28/§9.29, porque ahora tiene que cubrir
  la página entera y no solo la banda superior. Se puede reencuadrar a mano como cualquier
  fondo, pero un cambio de formato lo descarta (lo de siempre).
- **`chooseInk` mide una media.** Una foto cuya mitad inferior sea mitad cielo y mitad sombra
  puede elegir mal; para eso están los dos botones.
- El cristal sigue **duplicando el bitmap en memoria** mientras la plantilla está puesta, con el
  añadido de que ahora se refiltra cada vez que se mueve el deslizador de desenfoque.
- Sigue vigente lo que anotaba §9.28 de **«Mejorar foto»**: añadiría velo y filtros a la
  fotografía, que es justo lo que este diseño evita.


### 9.31 Tres bugs de la plantilla de noticias, y el desenfoque al 20 %

Reporte del usuario sobre §9.30: «el bloque difuminado no está del todo pegado al borde
derecho», «hay ocasiones en las que se quita la imagen de la noticia y se pone sólido azul
oscuro», y que el desenfoque por defecto fuera del 20 %. Más un encargo: comprobar a fondo los
botones. De ahí salieron **tres bugs encadenados**, y el segundo llevaba escondido desde §9.28.

#### Bug 1 — Fabric no serializa `selectable` ni `evented`

Ninguna de las cuatro propiedades de interacción (`selectable`, `evented`, `hasControls`,
`hoverCursor`) entra en `toObject()`. Comprobado sobre un `canvas_json` real: en los objetos de
la plantilla **no aparece ninguna**.

Consecuencia: **todo lo que la plantilla marca como chrome vuelve de `loadFromJSON` siendo
clicable y arrastrable**, con los valores por defecto de Fabric. Y el objeto que más daño hace
es el cristal, que cubre la fotografía entera: al reabrir un borrador, un clic en cualquier
punto de la imagen lo seleccionaba a él, de modo que se podía arrastrar —dejando la mitad nítida
y la difuminada descuadradas— o borrar de un `Delete`. Con la fotografía, lo mismo.

`normalizeNewsTemplate` rehace esos ajustes por rol, y se llama desde las **tres** rutas que
reconstruyen el lienzo: abrir la página, deshacer/rehacer y aplicar una plantilla. Es el mismo
patrón y el mismo motivo que `applyWorkspaceClip` (§9.16) y `normalizeBackgroundSource` (§9.18)
— `loadFromJSON` devuelve el lienzo a su estado *serializado*, no al que tenía en memoria.

**Los textos siguen siendo editables** (chip, cifra, unidad, titular y pie); lo que se bloquea es
el chrome, que es lo que nunca se debió poder coger.

#### Bug 2 — el logo suelto que acababa haciendo de fotografía

El más raro de los tres, y el que explica el «se quita la imagen y se pone azul».

La capa del logo se marca con `_isLogo`, que **tampoco se serializa** — y no debería hacer falta,
porque `withoutLogo` la retira antes de guardar. Pero si alguna vez se cuela una copia en el
`canvas_json`, al restaurarla vuelve **sin marca**: ni `withoutLogo` la retiraba al guardar ni
`applyLogoToCanvas` la sustituía (las dos usaban `.find`, o sea *la primera*), así que el diseño
acumulaba un logo más por apertura. Y como esas copias eran ya imágenes anónimas, el respaldo
*legacy* de `findBackgroundImage` **adoptaba una como la fotografía de fondo** y la marcaba
`_isBgImage`. Observado en un diseño de prueba: tres logos guardados, uno de ellos tagueado como
fondo y **un cristal desenfocado construido a partir del logo**.

Arreglo en [`logo.ts`](../src/client/lib/logo.ts): `isLogoObject` reconoce la capa **también por su
`src`**, no solo por la marca, y `withoutLogo`/`applyLogoToCanvas` operan sobre **todas** las que
haya, no sobre la primera. Con eso los diseños ya afectados **se curan solos** en cuanto se
abren: las copias sueltas se identifican, se retiran y dejan de guardarse. Verificado: el diseño
de prueba pasó de tres logos y un cristal falso a ninguno.

#### Bug 3 — el azul era un pestillo

`composeNewsTemplate` pintaba el lienzo de azul de marca cuando no encontraba fotografía, **y no
lo deshacía nunca**. Una sola composición sin imagen —tras borrarla sin querer (bugs 1 y 2), o
si Twenty falla— dejaba el azul grabado en el `canvas_json` para siempre.

Dos cambios:
- El color se fija **en los dos sentidos**: `backgroundColor = photo ? "#ffffff" : NAVY`. Eso
  cura solo cualquier diseño ya afectado, en cuanto vuelve a tener foto.
- Y antes de eso, **si el registro tiene imagen pero el lienzo no, se recupera**: el panel
  guarda el `imageUrl` de la última lectura y `compose` la carga con `applyBackgroundToCanvas`
  antes de componer. Así «Rehacer plantilla» *arregla* una foto perdida en vez de castigar con
  el azul.

#### La fotografía se bloquea mientras la plantilla está puesta

> **Revertido en §9.32.** `lockPhoto` ya no existe: la foto se arrastra y se escala como
> cualquier fondo, y su encuadre sobrevive a los recálculos de la plantilla. El razonamiento
> de abajo se conserva porque explica *por qué* se bloqueó y qué había que resolver antes de
> poder desbloquearla.

Es la raíz de los bugs 1 y 3 vista desde el otro lado: **con la plantilla puesta la foto era el
único objeto que recibía clics**, porque todo el chrome es `evented: false` y los textos solo
ocupan el tercio bajo. Cualquier clic sobre la mitad superior la seleccionaba.

`lockPhoto` la deja fuera del alcance del ratón, y `revertNewsTemplate` la devuelve a
interactiva. **No se pierde nada**: con la plantilla puesta el encuadre lo decide
`fitPhotoToPage`, que corre en *cada* `layout()` —cambio de formato, de cifra, de desenfoque—,
así que un reencuadre a mano ya se estaba descartando en silencio. Cover/Contain, el deslizador
de escala y «Mejorar foto» siguen funcionando: van por `findBackgroundImage`, no por la
selección. Y por si acaso, `object:modified` sobre el fondo re-sincroniza la geometría del
cristal (`resyncGlassGeometry`), que es barato porque no re-filtra.

#### El borde derecho

`fadeMask` generaba el degradado en un canvas de **1 px de ancho** escalado ×1080. Un origen de
un solo texel interpolado hasta el ancho de la página deja los bordes a medio alfa, y encima el
`absolutePositioned` añade el error de precisión de invertir la matriz del cristal, que va
escalado y desplazado. De ahí la tira sin difuminar a la derecha.

Ahora el origen tiene **8 px de ancho** y la máscara **se desborda 8 px por cada lado y por
abajo**. Desbordar es gratis: el recorte del área de trabajo (§9.13) ya corta a la página, y el
cristal no puede pintar más allá de la propia foto.

#### Desenfoque al 20 %

`DEFAULT_BLUR` 0.45 → **0.20**, y `BLUR_MIN` 0.15 → **0.05** para que el nuevo valor por defecto
no quede pegado al suelo del deslizador. **Sin compensar la legibilidad** (decisión expresa del
usuario): la sombra y el peso 600 se quedan como estaban.

#### Y uno más, de propina

`page-canvas.tsx` calculaba `saved` al principio de `bootstrap()` y lo consultaba después de dos
`await` largos (Twenty + la descarga de la imagen). Si el operador aplicaba la plantilla
entretanto, la rama del titular suelto seguía creyendo que la página estaba en blanco y **añadía
un segundo titular encima**. Ahora la condición se comprueba en vivo (`hasNewsTemplate` /
`hasRecordTitle`).

#### Verificado contra el build de producción

`:8788` con CSP real, Playwright, sobre una copia aparte de la base de datos. **Ninguna prueba
escribió en Twenty.** Una **matriz de 24 comprobaciones** sobre varias noticias reales, midiendo
tras cada acción que sigue habiendo exactamente una foto, un cristal alineado con ella y un fondo
que no es el azul de marca: aplicar / rehacer / rehacer otra vez; revertir y volver a aplicar;
las dos tintas; el deslizador en 0.05, 0.8 y 0.2; poner y vaciar la cifra; los tres formatos y
vuelta; Cover/Contain con la plantilla puesta; deshacer y rehacer. **Cero fallos, cero errores de
consola.**

Y las que van al grano de los bugs:
- **Tras recargar** un borrador guardado: un clic sobre la foto, sobre la zona difuminada y sobre
  la franja junto al borde derecho **no selecciona nada** (el panel se queda en "Canvas"), y un
  `Delete` a continuación no se lleva nada. Los tres textos —titular, pie y chip— **sí** abren el
  panel de texto.
- **Curación**: un diseño saboteado a mano (sin foto, sin cristal y con `background: #0a2540`)
  recupera la fotografía y vuelve a blanco al pulsar «Rehacer plantilla».
- **Logo**: el diseño con tres logos guardados y un cristal construido sobre uno de ellos queda
  limpio al abrirlo.
- **Borde derecho**: el recorte ampliado ×3 de la última columna de la página muestra el
  desenfoque llegando hasta el final; y la energía de bordes en las columnas del borde no supera
  la del centro (que era el síntoma).
- **Transición** continua con el desenfoque al 20 %.
- **Sin regresión**: un evento en modo cartel conserva sus `_tplRole`, su velo y su tema y no
  aparece ningún `_nwRole`; el registro sin foto sigue cayendo correctamente al azul de marca;
  persistencia idéntica entre dos aperturas; exportación 2160×2700.

#### La marca, arriba a la derecha y más grande

Petición aparte del usuario: con la foto a página completa, el faro a 66 px y arriba a la
izquierda se perdía. Pasa a **arriba a la derecha y a 96 px** de alto (`NEWS_LOGO_HEIGHT`), con
el mismo margen de 48 px. Sigue midiéndose contra la **parte opaca** del PNG y no contra su caja
(§9.28), que a la derecha significa descontar el lienzo transparente que queda pasado el faro.

#### Límite conocido

Con el desenfoque al 20 % el fondo **conserva bastante detalle**, así que sobre una fotografía
recargada el titular se lee peor que con el 45 % de §9.30. Es una decisión deliberada del
usuario; la salida es subir el deslizador en ese post concreto.


### 9.32 La foto, reencuadrable con la plantilla puesta, y el panel de capas

Dos peticiones del usuario sobre lo que dejó §9.31: que con la plantilla de noticias se pueda
mover y redimensionar el fondo, y que haya una sección de capas, «que suele ser muy útil en
este tipo de servicios».

#### Por qué la foto no se podía tocar, y por qué eran dos bloqueos

`lockPhoto` (§9.31) la dejaba `selectable: false, evented: false`. Pero **desbloquearla sola no
habría servido de nada**: `layout()` llama a `fitPhotoToPage` en *cada* pasada —componer,
cambiar de formato, mover el deslizador de desenfoque, poner la cifra, rehacer la plantilla—,
así que cualquier reencuadre a mano habría durado hasta la siguiente acción. Ese era además el
argumento con el que §9.31 justificaba el bloqueo: «un reencuadre a mano ya se estaba
descartando en silencio».

Así que primero hay que hacer que el encuadre signifique algo. `_nwFramed` es una marca
persistida sobre la foto —registrada en el mismo bucle de `customProperties` que `_nwRole`— que
dice «esto lo ha encuadrado el operador»; `fitPhotoToPage` se aparta cuando la ve, salvo que se
le pase `force`. Con eso, `lockPhoto` deja de tener sentido y se sustituye por `unlockPhoto`,
que llama a `makeBackgroundInteractive` — exactamente lo que ya hacía un fondo sin plantilla.

El riesgo que cerraba el bloqueo (un `Delete` despistado se llevaba la foto, y con ella el
cristal) tiene hoy dos salidas que en §9.31 no existían: «Rehacer plantilla» la recupera desde
el registro, y el candado del panel de capas la fija cuando el encuadre ya está bien.

**Quién resetea el encuadre y quién lo respeta**, que es toda la decisión de diseño:

| | encuadre manual |
|---|---|
| deslizador de desenfoque, cifra, «Rehacer plantilla» | se conserva |
| refresco desde Twenty al reabrir | se conserva (viaja al objeto de reemplazo) |
| **Cover** (panel derecho) | **resetea** — es el botón de vuelta |
| **Contain** | se respeta y se marca: es un encuadre elegido a propósito |
| cambio de formato | resetea — ese encuadre describía una página que ya no existe |
| «Volver al diseño normal» | resetea |

#### El cristal tiene que seguir a la foto *durante* el arrastre

`resyncGlassGeometry` ya existía como red de seguridad en `object:modified`. No basta: si la
copia desenfocada solo se recolocara al soltar, media página se movería y la otra media se
quedaría quieta durante todo el gesto — el aspecto exacto de algo roto. Se engancha también a
`object:moving` y `object:scaling`, que es barato porque solo copia la transformación; volver a
filtrar el bitmap en cada tick del ratón sí sería impagable.

Medido: durante el arrastre, la zona difuminada cambia un **0,178 %** de sus píxeles entre la
captura de medio arrastre y la de después de soltar — del orden del **0,134 %** que cambia la
foto nítida, que es puro repintado de Fabric (desactiva la caché del objeto mientras se
transforma y la reactiva al soltar). Si el cristal se hubiera quedado atrás serían el **30 %**,
calculado comparando esa misma zona consigo misma desplazada lo que duró el arrastre.

#### El panel de capas

Sección «Capas» en el rail izquierdo. Resuelve tres cosas que no tenían salida desde la
interfaz: seleccionar algo tapado por otra cosa (con la plantilla puesta, el cristal cubre la
fotografía entera), ocultar una capa un momento para ver lo que hay debajo, y reordenar sin
depender del orden en que se añadieron los objetos.

[`lib/layers.ts`](../src/client/lib/layers.ts) tiene el modelo; el componente solo pinta.

- **Nombres antes que tipos.** Se lee primero `_nwRole` y `_tplRole`: «Titular» dice mucho más
  que «Texto» y «Desenfoque» mucho más que «Imagen» — y son justo las capas que el operador no
  ha puesto él. Dos nombres se eligieron contra su clave: `band` es **«Zona de texto»**, porque
  desde §9.30 no pinta nada y llamarla «franja» haría buscar en el lienzo un bloque que no
  existe; y `chipBg` es **«Sección (fondo)»**, para que se lea como la pareja de «Sección».
- **El logo no se lista.** No se persiste (`withoutLogo` lo saca de todo lo que se serializa) y
  `applyLogoToCanvas` lo reconstruye al abrir la página y en cada cambio de tamaño: ofrecerlo
  como capa editable sería ofrecer cambios que se tiran.
- **El ojo no necesita nada especial**: `visible` es una propiedad estándar de Fabric y se
  serializa sola (verificado en `index.mjs:8138`). El candado **sí**: ninguna de las cuatro
  propiedades que lo hacen efectivo —`selectable`, `evented`, `hasControls`, `hoverCursor`—
  entra en `toObject()`. Ese es el bug de §9.31 otra vez, así que `_locked` es una propiedad
  propia y `applyLockState` la vuelve a traducir tras cada `loadFromJSON`, desde las **tres**
  rutas que reconstruyen un lienzo (abrir la página, deshacer/rehacer, aplicar una plantilla).
- **Un candado explícito manda sobre el papel del objeto.** `normalizeNewsTemplate` fija
  `selectable`/`evented` por rol; ahora un `_locked` explícito gana, en los dos sentidos. Es lo
  que permite **desbloquear el cristal** para ver la foto nítida y que la decisión sobreviva a
  recargar.

**Registro de `_locked`: una línea, no un bucle.** El `concat` de `toObject` es
`propertiesToInclude.concat(FabricObject.customProperties, this.constructor.customProperties)`,
o sea que **la lista de la clase base se añade siempre**, pase lo que pase con la de la
subclase. `_nwRole` y `_tplRole` se registran clase por clase porque el problema allí era el
contrario (una subclase con array propio *tapa* el heredado); para una propiedad nueva basta la
base. Se repite igualmente en las clases que declaran array propio, que cuesta una línea y deja
de depender de un detalle interno de Fabric.

#### Tres cosas que solo aparecieron al probarlo

- **El candado de la foto se perdía en cada apertura.** El refresco desde Twenty
  (`applyBackgroundToCanvas`, §9.4) **sustituye el objeto entero**, y arrastraba `_bgFit` y los
  filtros pero no el candado — el mismo agujero por el que ya se habían perdido antes el
  encuadre y los efectos. Se arrastra ahora **siempre**, dentro o fuera de `canKeepFraming`: un
  candado no describe este bitmap concreto sino el papel de «capa de fondo».
- **Soltar entre dos filas no hacía nada.** Entre fila y fila hay dos píxeles de separación, y
  ahí el `drop` no llegaba a ninguna: el arrastre se perdía en silencio. La lista lo recoge
  ahora ella misma y aplica el hueco que el indicador estuviera enseñando.
- **La fila no se podía arrastrar por casi ningún sitio.** Dos causas encadenadas, las dos
  invisibles leyendo el código: **Chromium no arranca un arrastre desde un elemento de
  formulario** (ni con `draggable={false}`, probado), así que con la zona del nombre siendo un
  `<button>` solo servían los pocos píxeles del asa; y el `onMouseDown` con `preventDefault`
  que llevaba —el patrón `keepFocus` de §9.21— **cancela el arrastre que el navegador iba a
  iniciar**. La zona del nombre pasa a ser un `<div role="button" tabIndex>` sin
  `preventDefault`; los botones de la derecha lo conservan, porque ahí sí importa y por ahí no
  se arrastra.

#### Verificado contra el build de producción

`pnpm run build` + `pnpm run start` con la CSP real (regla de §9.11/§10.3), con Playwright y
ratón real, sobre una **copia aparte de la base de datos**. 35 comprobaciones, todas en verde.

- **Fondo**: la foto se arrastra y se mueve de verdad (leído del `canvas_json` por la API, no de
  la pantalla); el cristal queda alineado y **la sigue durante el gesto** (las cifras de arriba);
  el encuadre sobrevive al desenfoque, a la cifra, a rehacer la plantilla y a recargar; **Cover**
  lo devuelve al automático con precisión exacta; el cambio de formato lo descarta y deja el
  margen inferior en 48,0 px; ningún `src` es una `data:` URL.
- **Capas**: la lista nombra las ocho piezas y no el logo; el clic selecciona; ocultar el
  desenfoque persiste y **el PNG exportado tampoco lo lleva** (0 píxeles del color en 2160×2700);
  bloquear la foto impide seleccionarla y `Delete` no se la lleva; los dos estados sobreviven a
  recargar (que es lo que prueba `applyLockState`); las flechas se deshabilitan en los extremos;
  reordenar con botón y arrastrando, en las dos mitades de la fila destino, persiste; `Ctrl+Z`
  deshace la reordenación.
- **Sin regresión**: un evento conserva sus `_tplRole`, su velo y su tema y no aparece ningún
  `_nwRole`, y su panel nombra sus bloques; un diseño sin CRM sigue igual; **un borrador guardado
  antes de este cambio** (fabricado quitándole las marcas nuevas y grabándole `selectable: false`
  en la foto) abre con la foto ya desbloqueada, sin duplicar nada y con la maqueta intacta;
  «Guardar en Twenty» completa y escribe en `imagenEditada` — **escritura de prueba revertida a
  vacío después**, como siempre. Cero errores de consola en todos los pasos.

#### Límites conocidos

- **Reordenar las piezas de la plantilla entre sí no sobrevive a un re-maquetado**: `layout()`
  las devuelve a su tramo contiguo encima de la foto en cada pasada. Lo que el operador añade a
  mano sí conserva su posición relativa (queda por encima), que es el caso que importa.
- **Ocultar una capa la quita también de la exportación.** Es lo estándar en un panel de capas,
  pero conviene decirlo: una capa oculta no es una capa «en pausa».
- **La fila no se arrastra agarrándola por los botones de la derecha**, por lo que dice arriba
  sobre Chromium. Se agarra por el nombre, que es la mitad izquierda; las flechas cubren el resto.
- **`chooseInk` no se recalcula al reencuadrar.** La tinta se eligió midiendo la zona baja de la
  foto en su encuadre anterior; si el reencuadre cambia mucho esa zona, la salida son los dos
  botones de tinta del panel «Noticia».
- **Con la foto ya interactiva, un `Delete` puede borrarla.** Es el riesgo que §9.31 cerró
  bloqueándola; hoy se recupera con «Rehacer plantilla» o se previene con el candado.

### 9.33 Corte recto en vez de degradado, y el titular a 72

> **La mitad de esta sección está revertida (§9.34).** El corte recto duró lo que se tardó en
> verlo en pantalla; el degradado volvió. Se conserva entera porque el trabajo de medición
> sigue sirviendo —es la prueba de que las dos cosas se distinguen objetivamente— y porque el
> razonamiento a favor del corte es el que habrá que rebatir si la idea reaparece. **El cuerpo
> fijo del titular sí sigue vigente**, ahora a 70.

Dos peticiones del usuario sobre §9.30/§9.31: «quiero que el corte entre la zona desenfocada y
la imagen sea un corte limpio, que se note de golpe la diferencia, quiero darle la profundidad»
y «la letra a un tamaño de 72».

#### El corte, y por qué esto simplifica el código en vez de complicarlo

§9.30 se escribió entera alrededor de la premisa contraria —«que no parezca que haya un
corte»— y de ahí salía su pieza más rebuscada: la máscara **tenía** que ser una imagen porque
Fabric dibuja un `clipPath` con `drawObject(ctx, forClipping = true)`, que fuerza el relleno a
negro opaco (`_setClippingProperties`) y se comía cualquier degradado en un `Rect`.

Para un corte recto eso deja de ser un obstáculo y pasa a ser justamente lo que hace falta, así
que `fadeMask` (un canvas de 8×512 con una rampa de alfa) se sustituye por `bandClip`, un `Rect`
con `absolutePositioned`. Se van con él tres cosas:

- el `FADE_RATIO` y la rampa de ~135 px;
- la **única `data:` URL que quedaba en el `canvas_json`** (los 222 bytes del PNG de la rampa,
  que §9.30 documentaba como excepción consciente);
- y los problemas de interpolación de sus bordes, que costaron el bug del borde derecho de
  §9.31 — un `Rect` no se interpola.

El corte cae **exactamente en `bandTop`**, el borde superior de la zona de texto, así que la
línea del corte y el sitio donde empieza a haber texto son la misma; el chip entra 64 px más
abajo, ya dentro de lo desenfocado. La máscara se desborda 8 px por los lados y por abajo, pero
**nunca por arriba**: ese borde es el corte y tiene que caer al píxel.

El razonamiento editorial, para que no se vuelva a invertir sin querer: un desenfoque que
*aparece* poco a poco se lee como una foto mal enfocada; uno que empieza en un borde recto se
lee como una decisión, y separa la fotografía de la zona de lectura.

#### El titular, fijo a 72

`D.headlineMax`/`headlineMin` (96 → 66) se sustituyen por un único `D.headlineSize = 72`, y
`fitHeadline` deja de elegir cuerpo: solo le queda la **válvula de seguridad** para cuando una
palabra suelta no cabe de ancho (`Textbox` no parte palabras, así que un compuesto largo
desborda por mucho que sobre altura), con un suelo del 70 % por debajo del cual el problema es
de datos y no de maquetación.

Con eso desaparece también `HEADLINE_MAX_LINES`: el número de líneas ya no limita nada. Si el
titular ocupa cuatro, la zona de texto crece hacia arriba y la fotografía se queda con menos
sitio — que es lo que `layout` ya sabía hacer desde §9.28, y la regla innegociable (el titular
no se superpone a la foto) se sigue cumpliendo por construcción, porque el contenido se ancla
por abajo y la franja se calcula *después*.

Un cuerpo fijo tiene además la ventaja que se le pide a una plantilla: **todos los posts se
parecen entre sí**. Medido sobre cuatro noticias reales de 81 a 109 caracteres, las cuatro caen
en 3 líneas y el corte queda en el 59,0 % de la altura en las cuatro.

#### Verificado contra el build de producción

`pnpm run build` + `pnpm run start` con la CSP real, con Playwright, sobre una copia aparte de
la base de datos. **Ninguna prueba escribió en Twenty.**

- **El corte es un corte**, medido con el perfil de nitidez fila a fila (`|I(x,y) − I(x+1,y)|`
  sobre la luminancia) en tres noticias: la caída va de 8,41 a 0,37 / 7,59 a 0,40 / 9,08 a 1,13,
  y **más de la mitad de esa caída ocurre en una sola fila** (5,37 de 8,04; 3,91 de 7,19; 4,53
  de 7,94). El degradado de §9.30 la repartía a lo largo de ~135 px y ninguna fila concreta
  bajaba apenas nada — el mismo perfil que entonces se usó para demostrar lo contrario.
- El `clipPath` guardado es un `Rect`, su `top` coincide con el de la zona de texto al píxel, y
  **no queda ninguna `data:image` en el `canvas_json`**.
- **Titular a 72** en las cuatro noticias, con cero solapes medidos par a par, margen inferior
  de 48,0 px exacto, ningún bloque por encima del corte y el corte dejando siempre más del 35 %
  de la página a la fotografía.
- **Sin regresión**: las cuatro suites de §9.32 pasan enteras (61 comprobaciones) — encuadre
  manual de la foto y su conservación, el cristal siguiendo el arrastre en vivo, el panel de
  capas completo, el evento en paralelo y el borrador anterior al cambio. Cero errores de
  consola.

#### Límite conocido

Con el desenfoque al 20 % (§9.31) el corte se ve, pero la diferencia entre las dos mitades es
moderada. Si se quisiera más profundidad, el deslizador «Desenfoque del fondo» del panel
«Noticia» es el sitio: ahí sí cambia cuánto separa el corte a las dos mitades, no dónde cae.

### 9.34 Vuelta al degradado, y el titular a 70

El corte recto de §9.33 duró un despliegue. Visto en pantalla, el usuario prefirió el degradado
de §9.30, y de paso ajustó el cuerpo del titular de 72 a **70**.

#### Qué se deshace y qué no

Se deshace **solo la máscara**: vuelven `FADE_RATIO` y `fadeMask` —el canvas de 8×512 con la
rampa de alfa, con todo lo que §9.30 documenta sobre por qué tiene que ser una imagen y no un
`Rect`— y con ellos la única `data:` URL del `canvas_json`, que sigue siendo una excepción
consciente de 222 bytes.

**No** se deshace el cuerpo fijo del titular: `D.headlineSize` se queda, solo baja a 70.
`fitHeadline` sigue sin elegir cuerpo y `HEADLINE_MAX_LINES` sigue sin existir. Los cuatro
titulares reales de 81 a 109 caracteres siguen cayendo en 3 líneas y el borde del desenfoque
queda en el 59,5 % de la altura en los cuatro (era el 59,0 % a 72).

#### Por qué el corte recto no funcionaba, para no repetirlo

La medición de §9.33 era correcta: el corte se notaba, y mucho. El problema era otro — sobre
una fotografía cualquiera, una línea horizontal dura a media página **compite con el titular**
en vez de sostenerlo: son dos elementos fuertes a la misma altura, y el ojo va antes a la línea
que al texto. El degradado no separa dos zonas, que era el objetivo declarado; lo que hace es
que la fotografía siga leyéndose como una sola imagen mientras el fondo se apaga bajo el texto.

#### Verificado contra el build de producción

`pnpm run build` + `pnpm run start` con la CSP real, sobre una copia aparte de la base de datos.
**Ninguna prueba escribió en Twenty.**

- **La transición vuelve a ser continua**, con la misma métrica de §9.33 pero medida **sobre la
  rampa conocida** y no buscando el mayor salto del lienzo — ese error de método daba números
  sin sentido, porque el borde inferior de la página contra el margen de trabajo (§9.13) es un
  salto mucho mayor que cualquier cosa del diseño. En tres noticias, la nitidez baja de 2,31 a
  0,48 / 0,91 a 0,28 / 1,56 a 0,62, y **el mayor salto de una sola fila es 0,13 / 0,08 / 0,04**,
  o sea entre el 4 % y el 12 % de la caída total. Con el corte recto una sola fila se llevaba
  el 67 %.
- El `clipPath` guardado vuelve a ser `Image`, la rampa arranca 135 px por encima de la zona de
  texto, y ningún `src` de imagen es una `data:` URL.
- **Titular a 70** en las cuatro noticias, cero solapes medidos par a par, margen inferior de
  48,0 px exacto y ningún bloque por encima del borde.
- **Sin regresión**: las cuatro suites de §9.32 pasan enteras (61 comprobaciones). Cero errores
  de consola.

### 9.35 Post y story: dos piezas por registro

Petición del usuario: que al abrir el editor desde una noticia o un evento se declare por URL
si se está maquetando el **post** o la **story** de Instagram; que en el caso de la story el
enlace de la imagen se escriba en **`imagenStory`**; y que la foto de origen sea la misma que
usa el post hoy.

Hasta ahora había **un solo borrador por (objeto, registro)** y el campo destino se **deducía
de la proporción del lienzo** (`height >= width * 1.7`, §9.27). Las dos cosas se llevaban mal
entre sí: la única forma de publicar una story era cambiar el tamaño a mano en el toolbar, y
como el lienzo era el mismo, hacerlo destruía la maqueta del post.

#### Lo que dice el CRM hoy (comprobado por MCP, corrige a §9.27)

**`news` ya tiene `imagenStory`** — el usuario lo añadió después de que se escribiera aquel
soporte, así que la afirmación de §9.27/§9.28 de que solo lo tenía `eventCustom` ya no vale.
Los dos objetos tienen hoy los mismos cuatro campos Links, dos de entrada y dos de salida:

| campo | qué es |
|---|---|
| `editarImagen` | enlace de entrada al editor — relleno por el flujo de n8n que crea el registro |
| `editarImagenStory` | el mismo para la story — **vacío en todos los registros** |
| `imagenEditada` | destino de la imagen del post |
| `imagenStory` | destino de la imagen de la story |

Activar `news` es literalmente una línea (`storyImageField: "imagenStory"` en la tabla
`OBJECTS`): el `target` y el fallback de `setRecordEditedImage` ya existían desde §9.27. El
campo sigue siendo **opcional** en `TwentyObjectDef` aunque hoy lo tengan los dos, porque el
fallback es lo que evita perder el trabajo si un objeto futuro no lo tuviera.

#### La clave de un borrador pasa a ser una terna

`?format=post|story`, junto a `recordId` y `objectType`. **Ausente o desconocido vale `post`**,
igual que `objectType` vale `news`: los enlaces que ya están en las fichas no lo llevan y
siguen abriendo exactamente el borrador de siempre.

La decisión de fondo —que el usuario eligió frente a compartir un solo lienzo— es que **post y
story son dos borradores independientes del mismo registro**, cada uno con su tamaño y su
maqueta. Compartirlos habría significado que abrir un enlace redimensiona y re-maqueta lo que
había hecho el otro, en los dos sentidos.

Eso convierte la clave de `designs` en `(objeto, registro, formato)`: columna nueva
`publication_format` y el índice único ampliado. Los `COALESCE` del índice y de las consultas
son ya **dos**, uno por cada vez que la clave ha crecido, y hacen lo mismo que hizo el primero:
las filas anteriores tienen la columna a `NULL` y se leen como lo que son —noticias, y posts—
sin tocar ni una. `migrate()` en `db.ts` ya tenía los dos patrones exactos que hacían falta
(añadir columna por `PRAGMA table_info`, y **detectar el índice desfasado por su SQL** en vez
de por un número de versión) y solo hubo que extenderlos.

Detalle menor pero necesario: los dos borradores comparten titular, así que el de story lleva
un sufijo `· Story` en el nombre o en la galería serían dos filas idénticas.

**Y la clave del ref guardia de `app.tsx` tiene que incluir el formato.** Sin eso, ir del
enlace del post al de la story en la misma sesión no reabriría nada — el ref ya habría visto
ese par y se saltaría la apertura.

#### El destino lo decide el enlace, no la proporción del lienzo

Segunda decisión del usuario, y la que quita la ambigüedad que tenía §9.27: el formato se
guarda con el diseño y **manda siempre**. Un borrador de story escribe en `imagenStory` aunque
el operador cambie el tamaño a 1080×1080 desde el desplegable del toolbar — cambiar el tamaño
reencuadra la pieza, no la convierte en otra. Verificado explícitamente, porque es justo el
caso que la regla anterior resolvía al revés.

El **contrato de subida no cambia**: `publish-image` sigue recibiendo `target=feed|story` en
el multipart y `ImageTarget` sigue llamándose igual en el servidor; `publishToTwenty` mapea
`post → feed` en una línea. Así no hubo que tocar el handler ni su logging por fases (§9.10).

#### Lo que no hizo falta tocar

`page-canvas.tsx` (el bootstrap y el refresco de la imagen desde Twenty son idénticos para las
dos piezas: **la foto de origen es la misma**, que era el requisito), `toolbar.tsx` (su mensaje
ya distinguía por `field === "imagenStory"` desde §9.27), `left-sidebar.tsx` (solo mira el
objeto) y las dos plantillas, que ya se re-maquetan a 1080×1920 desde §9.27/§9.28.

#### Verificado contra el build de producción

`pnpm run build && pnpm run start` en `:8788` con la CSP real (regla de §9.11/§10.3), con
Playwright y ratón real, sobre una **copia aparte de la base de datos**.

- **Migración** sobre una base creada con el **esquema antiguo** y dos borradores dentro (uno
  sin tipo, de News, y uno de evento): columna añadida, índice rehecho a la terna, las dos
  filas intactas con `publication_format` a `NULL`. `schema.sql` corriendo antes de la
  migración no falla pese a que su índice menciona una columna que aún no existe (el
  `IF NOT EXISTS` cortocircuita antes de resolver nombres).
- **Find-or-create**, cinco casos: sin `format` retoma el borrador de siempre; `format=post`
  explícito, el mismo; `format=story` crea uno **nuevo** en 1080×1920; repetirlo retoma ese
  mismo (idempotente); `format=zzz` cae a post.
- **En navegador, con una noticia real**: dos borradores distintos, y el `bgSrc` guardado de
  los dos es **la misma URL del proxy** (`/api/twenty/news/<id>/image`) — el requisito de que
  la foto de referencia sea la misma. Sin `data:image` en ningún `canvas_json`.
- **Destino en el CRM real**, leyendo el registro de vuelta por MCP: desde la story escribe en
  **`imagenStory`** con el toast «Guardado en Imagen Story»; desde el post, en
  **`imagenEditada`**. Y con el lienzo de la story cambiado a 1080×1080, **sigue yendo a
  `imagenStory`**.
- **Plantilla de noticias a 9:16**: se aplica con todos sus roles, margen inferior de 48,0 px
  exacto y sin data URLs.
- **Sin regresión en eventos**: los dos borradores componen su plantilla (el de story entra en
  modo cartel), conservan `_tplRole` y su velo, sin ningún `_nwRole` de por medio; publicar
  desde la story del evento sigue yendo a `imagenStory`. Un `:type` inventado sigue dando
  `400` en las dos rutas.
- **Las cuatro escrituras de prueba en el CRM revertidas a vacío** después, como siempre
  (comprobado con una consulta que ya no encuentra ninguna URL de `localhost`). Cero errores
  de consola en todos los pasos.

#### Pendiente, fuera de este repo

**`editarImagenStory` está vacío en todos los registros**: hay que rellenarlo con
`…/edit?recordId={{id}}&objectType=news|event&format=story`. `editarImagen` lo pone el flujo
de n8n que crea el registro, así que lo natural es añadir ahí la segunda fórmula al lado de la
que ya existe; para los registros ya creados haría falta un backfill puntual. Hasta que eso
exista, la story se abre pegando el parámetro a mano en la URL.

### 9.36 Carruseles de eventos: varias páginas desde un registro

25/12/2026. Un carrusel para Instagram con los eventos de la semana y otro con los del finde,
elegidos a mano en Twenty. El objeto `carruseles`, sus campos y las dos relaciones del evento
están en `../DOCUMENTACION.md` §3.14; el diseño, en `../DESIGN.md` §7.4.

#### Lo que cambia respecto a noticias y eventos

Hasta aquí, un registro era **una** imagen de origen y **una** página compuesta. Un carrusel no
tiene imagen propia y rellena todas sus páginas. Por eso en el servidor no es un tercer
`TwentyObjectType` sino rutas aparte (`/api/twenty/carrusel/…`), que van **antes** que las de
`:type` para que no se las queden.

- **El reparto lo hace el servidor** (`src/server/carrusel.ts`): cuántas páginas crear y qué va
  en cada una es la misma regla, y en dos sitios acabaría dejando una lámina en blanco.
- **`pages.lamina`** (columna nueva, con migración) dice qué lámina es cada página. NULL en las
  demás, también en las que añada el operador, que «Rehacer» respeta y deja antes del cierre.
- **Rehacer crea páginas nuevas**, no vacía las que hay: cambia el id, el lienzo se desmonta y
  el camino es el mismo que al abrir por primera vez. El registro se lee **antes** de borrar.
- **Los carteles** salen por la ruta de siempre, `/api/twenty/event/:id/image`.
- **Guardar** sube las láminas de una en una a `/api/uploads` y solo al final apunta todas las
  URL en Twenty. Si se corta, el registro conserva las anteriores.

#### Trampas encontradas

- **El autoguardado guardaba láminas a medio montar.** Se montan a la vez, y la primera en
  acabar programa un guardado que recorre todas. Una página guardada vacía cuenta como hecha y
  no se recompone nunca. `pendingSlides` (`use-canvas.ts`) las excluye hasta que terminan; si
  una falla, sigue en blanco y se reintenta al recargar. Mientras haya alguna, no se exporta.
- **`Textbox` se ensancha solo** cuando una palabra no cabe, ya desde el constructor. Un hashtag
  largo se salía de la página y para Fabric medía lo correcto: hay que pasarle el ancho aparte.
- **`instanceof Response` no funciona en el servidor**: `@hono/node-server` sustituye el global,
  y lo que crea `Response.json()` no lo cumple. Los errores se devuelven como datos.
- **`cropX`/`cropY` no sirven para recortar** una foto de más de 4096 px: van en píxeles del
  bitmap, que al reabrir vuelve a otro tamaño (§9.18). La portada recorta con `clipPath`.
- `TALLERES_Y_FORMACION` no estaba en `CATEGORY_LABELS` y se habría pintado el identificador en
  el post de un evento. Ahora es «Taller».

#### Verificado contra el build de producción

Con Edge, un Twenty **simulado** y carteles de la agenda
pública: 1, 2, 7, 16 y 20 eventos (avisa de los 4 que sobran); título de cuatro líneas, hashtag
de 50 letras, emojis, evento sin imagen, patrocinado, exposición ya abierta y evento fuera de
fechas; guardar y reabrir; rehacer con otra selección y una página propia; carrusel vacío,
inexistente y con un cartel que no carga; base de datos anterior a la columna `lamina`; pantalla
de densidad 2; y que un evento y una noticia sueltos siguen abriéndose igual. Sin `data:image`
en ningún `canvas_json`.

El mismo día, con el objeto ya creado, se repitió contra el **Twenty real**: 16 eventos y las
10 láminas guardadas en orden en `imagenes`. La prueba se deshizo.

#### Límites conocidos

- Si se cambia en Twenty la imagen de un evento por otra de distinta proporción, la lámina ya
  guardada la enseña mal encuadrada hasta rehacer el carrusel.
- El tamaño está fijo en 1080×1350: la plantilla no se re-apila.

---

## 12. La fuente: dos CRMs, un repositorio (🗄️ capacidad archivada, 30/8/2026)

> **La migración a Directus se evaluó y se descartó el 30/8/2026** — Twenty sigue
> siendo la fuente de verdad editorial; el motivo está en
> `../contexto-proyecto.md`. Lo que sigue describe una capacidad que **el código
> todavía tiene pero que no está desplegada**: solo existe
> `opendesign.elfarodealicante.com` y corre con `FUENTE=twenty`. No se revirtió
> el código porque no hacía falta — el adaptador `directus.ts` no interfiere con
> el circuito de Twenty mientras nadie fije `FUENTE=directus`. Se deja tal cual
> por si algún día se retoma; hasta entonces, es historia, no arquitectura activa.

Durante la Fase 3 del proyecto Directus (28/8/2026) este editor llegó a servir a **dos
sistemas distintos**: Twenty CRM, como siempre, y Directus, el CMS que iba a sustituirlo. No
hubo fork ni copia del repo — hay una **fuente**, elegida por la variable `FUENTE`, y estaba
previsto construir una segunda Application de Dokploy del mismo `master` (§12.3); esa segunda
Application nunca se desplegó.

El motivo de no forkear fue el mismo de siempre: la mayor parte del código (plantillas,
paneles, canvas) es agnóstica de la fuente y es la parte que más se toca. Un fork la
habría congelado en el momento exacto en que dejó de estar terminada.

### 12.1 La frontera

`src/server/fuentes/twenty.ts` ya era un adaptador con dos funciones de superficie
(`fetchRecord`, `setRecordEditedImage`) mientras el resto del servidor y **todo** el
cliente eran genéricos y solo pasaban `objectType`/`format` de largo. Añadir una segunda
fuente fue escribir un adaptador nuevo con la misma forma, no rediseñar nada.

```
src/server/fuentes/
├── tipos.ts    — los tipos, los `coerce*` y la interfaz `Fuente`
├── twenty.ts   — GraphQL contra el CRM + `putUpload` local
├── directus.ts — REST contra Directus, autenticado con `Authorization: Bearer`
└── index.ts    — `FUENTE === "directus" ? directus : twenty`. Ausente = twenty.
```

```ts
interface Fuente {
  readonly nombre: "twenty" | "directus";
  leerRegistro(tipo, id): Promise<RegistroEditable | null>;
  leerImagenOrigen(tipo, id): Promise<Response | null>;
  guardarArte(tipo, id, bytes, mime, target): Promise<{ campo: string; url: string }>;
}
```

`leerImagenOrigen` devuelve la respuesta cruda para que la ruta haga streaming sin
materializar la imagen en memoria. Cada fuente autoriza a su manera: Twenty firma la URL,
Directus exige la cabecera `Authorization: Bearer`.

### 12.2 Lo que NO cambió, y es deliberado

- **Las rutas siguen llamándose `/api/twenty/…`** aunque la fuente sea otra. El `bgSrc` de
  los borradores guardados lleva `/api/twenty/:type/:id/image` grabado dentro de su
  `canvas_json` (y los más viejos, `/api/news/:id/image`): renombrarlas dejaría sin fondo
  a todos los diseños existentes de golpe. El nombre es historia, no descripción.
- **`objectType` sigue siendo `news`/`event`** en la URL de entrada. La fuente `directus`
  traduce a `contenidos.tipo = "noticia"/"evento"` por dentro. Mantener un solo vocabulario
  en la URL es lo que evita bifurcar plantillas, `DEFAULT_CANVAS_SIZE` y los tipos del
  cliente.
- **Los nombres de campo que ve el cliente son los de Twenty** (`fechaDeInicio`,
  `todoElDia`, `municipio`...) aunque en Directus se llamen distinto (`inicio`,
  `todo_el_dia`...): `directus.ts` traduce al construir `RegistroEditable.fields`, así que
  `event-fields.ts` no sabe de dónde vino el registro.
- **`schema.sql` y las tres columnas `twenty_*` de `designs`.** Cada Application tiene su
  propio SQLite, así que no hace falta ninguna columna de origen y no hubo migración.
- Todo el editor puro: `use-canvas.ts`, las plantillas, los paneles, `page-canvas.tsx`.

### 12.3 Las dos Applications (la segunda nunca llegó a existir)

| | `opendesign.elfarodealicante.com` | (planeada, sin desplegar — proyecto descartado) |
|---|---|---|
| `FUENTE` | `twenty` (o ausente) | `directus` |
| Habla con | `crm.elfarodealicante.com` por GraphQL | `cms.elfarodealicante.com` por REST |
| Escribe el arte en | su propio `/data/uploads`, y la URL en un campo Links del CRM | Directus Files, carpeta `arte-publico` |
| `PUBLIC_BASE_URL` | obligatoria | **no se define** |
| `TWENTY_API_URL` / `TWENTY_TOKEN` | obligatorias | **no se definen** |
| `DIRECTUS_URL` / `DIRECTUS_TOKEN` / `DIRECTUS_ARTE_PUBLICO_FOLDER` | no aplican | obligatorias |
| `GET /api/uploads/…` público | **sí**, y hace falta (ver arriba) | **no**: se cierra |

Volumen, dominio, Basic Auth y health check, cada una el suyo, según §11 — **solo aplica a
la columna de Twenty**, la única que existió. Entre el 29 y el 30/8 hubo, por un rato,
solo una Application con `FUENTE=directus` reutilizando el mismo servicio (no una segunda
Application nueva); ya se revirtió a `twenty` (`DOCUMENTACION.md` §5.4).

### 12.4 El agujero público, solo donde hace falta

La excepción de auth sobre `GET /api/uploads/` (§«es público a propósito») existe para que
Twenty y **Meta** puedan descargar el arte sin cabeceras. En la instancia de `directus` no
hace falta: el arte no se queda aquí, vive en Directus Files y se sirve público desde la
carpeta `arte-publico` (permiso del rol Public filtrado por esa carpeta, ver
`../archivo/DirectusCMS/README.md`). Así que esa excepción está condicionada a `FUENTE !==
"directus"`. El navegador del operador no la necesita en ningún caso — lleva Basic Auth.

### 12.5 Reemplazar el binario, no crear uno nuevo

`directus.ts` distingue si el contenido ya tiene un `arte_post`/`arte_story`: si lo tiene,
hace `PATCH /files/{uuid}` (reemplaza el binario, misma URL); si no, `POST /files` +
`PATCH /items/contenidos/{id}` para enlazarlo. La alternativa —subir siempre un fichero
nuevo— dejaría huérfanos los anteriores y, peor, invalidaría la URL que ya pudiera estar
programada en una fila de `publicaciones`: si el arte se reedita después de programar la
story, Meta tiene que poder descargar la versión buena sin que nadie toque esa fila.

Probado de extremo a extremo el 28/8/2026 contra la instancia real: `leerRegistro` (noticia
y evento, con `municipio`/`categoria` resueltos a su nombre legible), `leerImagenOrigen`,
`guardarArte` creando el primer arte, reemplazándolo, y creando la story aparte; y el acceso
público sin token a las dos URLs resultantes.

### 12.6 Una trampa que costaría encontrar

`CATEGORY_LABELS` (`src/client/lib/event-fields.ts`) traducía la clave del enum de Twenty a
la etiqueta del cartel, y una clave desconocida daba `null`: **la categoría desaparecía del
diseño sin decir nada**. Las categorías de evento de Directus salen de `categorias.nombre`
(sincronizado desde el catálogo de la web) y no son esas claves. El fallback es el propio
valor recibido: Twenty sigue resolviendo por la tabla, Directus manda el nombre ya legible y
se pinta tal cual.
