# XXCRA99R

Extensión de Chrome que, al abrirla sobre cualquier web, captura **todo su código, su diseño, sus assets y sobre todo sus animaciones**. Inspirada en Woblo, con foco en el código.

## Instalar
1. Abre `chrome://extensions` y activa **Modo de desarrollador**.
2. **Cargar descomprimida** → elige esta carpeta (`XXCRA99R`).
3. Fija el icono XR en la barra. Al pulsarlo se abre el panel lateral.

## Qué hace
| Botón | |
|---|---|
| **Capturar** | DOM renderizado + HTML original, todos los CSS y JS (también los cross-origin), JSON/Lottie, y los archivos fuente originales si el sitio publica source maps. Analiza diseño, assets y animaciones. |
| **Inspeccionar** (`Alt+Shift+X`) | Mide al pasar el ratón; clic = captura el elemento como componente HTML autónomo con todas sus reglas CSS, estados `:hover`/`:focus`, media queries, `@keyframes`, `@font-face` y variables. `↑` sube al padre, `Esc` sale. |
| **Grabar** | Mientras navegas, haces scroll o hover: registra cada animación CSS/WAAPI que se dispara, los cambios de clase que las provocan, y el movimiento hecho por JS (GSAP, rAF…) que convierte en `@keyframes` y `el.animate()`. |
| **↓** | ZIP con todo. |
| **Responsive** (pestaña) | Detecta los cortes de `@media` del sitio, emula los tamaños que actives — Móvil 375, Tablet 768, Escritorio 1440, Pantalla ancha 1920 y Personalizado (uno o varios anchos; clic en un corte de su CSS para añadirlo), cada uno con su ancho editable e interruptor —, recorre la página, hace captura de pantalla completa y compara: qué se oculta, qué cambia de layout (flex, columnas grid), tipografía por ancho con versión fluida `clamp()`, animaciones que solo existen en un tamaño y todas las reglas agrupadas por media query. |

### Varias páginas (pestaña Sitio)
**Buscar páginas del sitio** lee `robots.txt` y `sitemap.xml` (también índices de sitemaps) y los enlaces del menú, la cabecera y el pie. Te da una lista con casillas agrupada por secciones, con las principales ya marcadas. Los enlaces peligrosos (cerrar sesión, borrar, carrito, admin) se omiten. **Recorrer** abre una pestaña nueva y en cada página: carga, hace scroll despacio grabando las animaciones, **pasa el ratón** por botones, enlaces, tarjetas y todo lo que tenga reglas `:hover` o `cursor: pointer` (con el ratón real de DevTools, sin hacer clic; hasta 2 elementos por tipo y 28 por página), y hace la captura completa (opcional: captura máxima, modo profundo, grabación, hover y responsive). El ZIP del sitio guarda el CSS/JS compartido una sola vez en `code/`, lo propio de cada página en `pages/`, y un design system y unas animaciones sumados de todo el sitio.

### Historial
Cada captura (y cada recorrido) se guarda en IndexedDB dentro del navegador y sigue ahí al cerrar el panel o Chrome. Desde la pestaña **Historial** se puede volver a ver, descargar el ZIP o borrar. Se desactiva en Opciones → Guardar historial.

### Animaciones que capta
- `@keyframes`, reglas con `animation`/`transition`, estados `:hover/:focus/:active`, scroll-driven (`animation-timeline`), View Transitions, `@property`, `@starting-style`
- Animaciones activas (Web Animations API) → código `el.animate()` listo para pegar
- GSAP: tweens vivos, ScrollTriggers y (modo profundo) cada llamada `gsap.to/from/fromTo/timeline` con su stack
- Lottie (JSON), Webflow IX2, Framer appear, Swiper, AOS, Elementor, particles, Lenis, ScrollReveal
- Shaders WebGL (GLSL), CSS-in-JS, SVG SMIL, IntersectionObserver
- Extractos del código JS que anima (prefiere las fuentes originales de los source maps)

### Opciones
- **Captura máxima**: usa el protocolo de DevTools (`chrome.debugger`) para sacar scripts dinámicos, `eval`, hojas construidas e iframes. Chrome muestra un aviso mientras dura.
- **Modo profundo en este sitio**: recarga la página con ganchos desde el primer milisegundo (shaders, `el.animate()`, GSAP, anime.js, CSS-in-JS, IntersectionObserver, shadow roots cerrados).

### Diseño (como Woblo)
Paleta con roles y escalas OKLCH de 11 pasos, contraste WCAG, tipografías y escala, radios, sombras, degradados, tokens de movimiento. Exporta CSS variables, Tailwind v4 `@theme`, shadcn/ui, DTCG JSON, SCSS y `DESIGN.md`. Clon de la página en un solo HTML.

## Estructura
```
manifest.json, background.js
content/collector.js   análisis de la página (MAIN world) + grabadora
content/inspector.js   inspector de elementos (overlay en Shadow DOM)
content/hooks.js       ganchos del modo profundo (document_start)
lib/                   captura de código, source maps, animaciones, design system, zip
sidepanel/             interfaz
brand/                 logo (wordmark + icono XR), generado con el método del brandkit XX99
tests/                 tests de punta a punta con Playwright (fixture/ es una web local de prueba)
tools/                 recorrido de un sitio desde la terminal y fusión de capturas
```

## Desarrollo
Los tests cargan la extensión en Chromium de Playwright (Chrome de marca ya no acepta `--load-extension`) y abren el panel como `sidepanel/index.html?tab=<id>`, que expone `window.__xcr`.

```bash
npm install
npx playwright install chromium
npm test                  # captura, recorrido del sitio y responsive sobre tests/fixture (salidas en tests/out/)
```

Herramientas:
- `node tools/crawl-site.mjs <url> <salida.zip> [/ruta,/otra]` — recorre el sitio entero sin abrir Chrome (captura máxima, modo profundo, grabación con scroll y hover, responsive; `NORESP=1` lo salta) y escribe el ZIP del sitio.
- `python3 -I tools/merge-capture.py SITIO.zip MANUAL.zip CARPETA NOMBRE` — fusiona una captura manual de la home (con su grabación) en el ZIP de un recorrido: código y assets sin duplicar, la grabación en `pages/01-…/manual/`.

Todo corre en local: nada sale del navegador.
