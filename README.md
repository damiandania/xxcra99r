# XXCRA99R

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE) ![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)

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

### Comparar una copia con el original (pestaña Comparar)
Para cuando clonas un sitio: pones la dirección del **original** y la de la **copia** (p. ej. `http://localhost:3000`), las páginas (una ruta por línea, o «Usar las marcadas en Sitio») y compara a los tamaños activos de la pestaña Responsive. Abre los dos en una pestaña nueva, uno tras otro, emulando cada ancho con DevTools, y:
- **Píxeles**: capturas de página completa alineadas sección por sección (un desfase arriba no pinta de rojo todo lo de abajo). Lo que se mueve solo (vídeos, carruseles, cintas de logos) se detecta y se ignora (azul).
- **Estilos**: empareja cada texto, botón e imagen por su contenido y compara tipografía, tamaño, interlineado, color, fondo, radio, borde, sombra, padding, opacidad, transición de hover, ancho, alto, posición y la distancia con el elemento anterior.
- **Resultado**: % de parecido por página y ancho, la imagen de diferencias y la lista «propiedad: original → copia» en el panel; **Informe completo** abre una pestaña con las vistas Diferencias / Cortinilla / Lado a lado; **Copiar cambios** copia esa lista en Markdown para corregir a mano o pasársela a un agente; **Descargar (.zip)** guarda `index.html`, `DIFERENCIAS.md`, `resultado.json` e `img/`.
- Cada comparación se guarda en el navegador (como el historial) y se puede volver a abrir o borrar desde la misma pestaña. No hace falta volver a recorrer el original: se mide en vivo en unos segundos por página y ancho.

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
lib/                   captura de código, source maps, animaciones, design system, comparador, zip
sidepanel/             interfaz (panel lateral) e informe completo de una comparación
brand/                 logo (wordmark + icono XR), generado con el método del brandkit XX99
tests/                 tests de punta a punta con Playwright (fixture/ es una web local de prueba)
```

## Desarrollo
Los tests cargan la extensión en Chromium de Playwright (Chrome de marca ya no acepta `--load-extension`) y abren el panel como `sidepanel/index.html?tab=<id>`, que expone `window.__xcr`.

```bash
npm install
npx playwright install chromium
npm test                  # captura, recorrido del sitio, responsive y comparar sobre tests/fixture (salidas en tests/out/)
```

Todo corre en local: nada sale del navegador.

## Licencia
[MIT](LICENSE) © 2026 Damian. Puedes usar, copiar, modificar y redistribuir el código, también en proyectos comerciales, siempre que conserves el aviso de copyright y la licencia. Se ofrece tal cual, sin garantía.

- Las fuentes Inter y Sixtyfour tienen su propia licencia (SIL OFL 1.1): ver [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- **Marca**: el nombre XXCRA99R, el monograma XR y los logos de `brand/logo/` e `icons/` no forman parte de la licencia MIT. Una versión modificada que se publique debe llevar otro nombre y otro logo.
