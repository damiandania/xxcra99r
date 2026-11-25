"""Merge a single-page XXCRA99R capture (made by hand, with a manual recording) into a site ZIP.

usage: python3 -I merge_capture.py SITE.zip MANUAL.zip OUT_DIR NAME
Writes OUT_DIR/NAME/ (folder) and OUT_DIR/NAME-xxcra99r.zip.
"""
import hashlib
import json
import os
import shutil
import sys
import zipfile
from collections import defaultdict

site_zip, manual_zip, out_dir, name = sys.argv[1:5]
S, M = zipfile.ZipFile(site_zip), zipfile.ZipFile(manual_zip)


def load(z):
    out = {}
    for n in z.namelist():
        if n.endswith('/'):
            continue
        rel = n.split('/', 1)[1] if '/' in n else n
        out[rel] = z.read(n)
    return out


files, man = load(S), load(M)
sha = lambda b: hashlib.sha1(b).hexdigest()
home = next(p.split('/')[1] for p in files if p.startswith('pages/01-'))
H = f'pages/{home}'
mrep = json.loads(man['report.json'])
mw = mrep['meta']['viewport']['w']


def with_suffix(rel, tag='manual'):
    base, ext = os.path.splitext(rel)
    return f'{base}-{tag}{ext}'


hash_sets = defaultdict(set)
for rel, b in files.items():
    hash_sets[rel.split('/')[0]].add(sha(b))
for t in ('js', 'css', 'data'):
    hash_sets[f'{H}/{t}'] = {sha(b) for rel, b in files.items() if rel.startswith(f'{H}/{t}/')}
added, dup = defaultdict(list), defaultdict(int)


def add(rel, data, group, pool=None):
    pool = pool or rel.split('/')[0]
    h = sha(data)
    if h in hash_sets[pool]:
        dup[group] += 1
        return
    if rel in files:
        rel = with_suffix(rel)
    files[rel] = data
    hash_sets[pool].add(h)
    added[group].append(rel)


for rel, data in sorted(man.items()):
    top, _, rest = rel.partition('/')
    if top in ('js', 'css', 'data'):
        sub = rest.split('/')[0]
        if sub in ('inline', 'devtools'):
            add(f'{H}/{top}/{rest}', data, 'código de la página', pool=f'{H}/{top}')
        else:
            add(f'code/{top}/{rest}', data, 'código compartido', pool='code')
    elif top == 'sources':
        add(rel, data, 'fuentes originales')
    elif top == 'assets':
        add(rel, data, 'assets')
    elif top == 'animations':
        if rest.startswith('recording/'):
            files[f'{H}/manual/{rel}'] = data
            added['grabación manual'].append(f'{H}/manual/{rel}')
        elif files.get(f'{H}/{rel}') != data:
            files[f'{H}/manual/{rel}'] = data
            added['animaciones (versión de tu captura)'].append(f'{H}/manual/{rel}')
    elif rel == 'report.json':
        files[f'{H}/manual/report.json'] = data
    elif rel == 'html/rendered.html':
        files[f'{H}/manual/rendered-{mw}px.html'] = data
    elif rel == 'clone/index.html':
        files[f'{H}/manual/clone-{mw}px.html'] = data
    elif top == 'components':
        add(f'{H}/{rel}', data, 'componentes del inspector')
    # html/original.html, tokens/, DESIGN.md, README.md: the site versions already cover them (all pages)

rec_readme = man.get('animations/README.md', b'').decode()
import re
m_rec = re.search(r'Grabación \(([\d.]+)s\)\*\*: (\d+)', rec_readme)
rec_line = f'{round(float(m_rec.group(1)))} s ({m_rec.group(2)} piezas de movimiento)' if m_rec else 'tu sesión'
hooks = mrep['animations']['hooks']
files[f'{H}/manual/README.md'] = f"""# Tu captura manual de la home

Capturada a mano en tu Chrome ({mrep['meta']['capturedAt']}), ventana de {mw}px, con modo profundo.
Mientras grababas navegaste por el sitio (Framer cambia de página sin recargar), así que la grabación
incluye hover y animaciones de varias páginas, no solo de la home.

- `animations/recording/` — tu grabación, {rec_line}: `recorded-motion.css` (@keyframes), `recorded-motion.js` (el.animate), `timeline.md`, `recording.json`
- `animations/…` — los archivos de animación de tu captura que difieren de la captura automática
- `report.json` — datos en bruto de tu captura (hooks del modo profundo: {len(hooks.get('waapi', []))} llamadas el.animate, {len(hooks.get('cssInJs', []))} CSS-in-JS, {len(hooks.get('intersection', []))} IntersectionObserver)
- `rendered-{mw}px.html`, `clone-{mw}px.html` — el DOM y el clon tal como estaban en tu pantalla

La captura automática de la misma página está en la carpeta de arriba (`../animations/recording/` es su grabación con scroll y hover automáticos).
""".encode()

summary = '\n'.join(f'| {g} | {len(added.get(g, []))} | {dup.get(g, 0)} |' for g in [*added, *[d for d in dup if d not in added]])
fusion = f"""# Fusión de capturas

Esta carpeta junta dos capturas de {mrep['meta']['origin']} hechas con XXCRA99R:

1. **Recorrido automático del sitio** (base): {sum(1 for p in files if p.startswith('pages/') and p.endswith('/report.json') and '/manual/' not in p)} páginas con captura máxima, modo profundo,
   grabación con scroll lento y paso del ratón por botones y enlaces, y responsive a 6 anchos.
2. **Tu captura manual de la home**: grabación de {rec_line} hecha navegando tú, con hover reales.

## Qué se tomó de cada una
- Estructura, páginas, responsive, design system (`tokens/`, `DESIGN.md`) y animaciones del sitio: del recorrido automático, porque cubre todas las páginas.
- De tu captura se añadió lo que el recorrido no tenía:

| qué | añadidos | ya estaban (iguales) |
|---|---|---|
{summary}

- Tu grabación y los datos de tu sesión están en `{H}/manual/` (ver su README).
- El código, las fuentes originales y los assets se fusionaron sin duplicados (por contenido). Si un archivo
  existía con el mismo nombre pero distinto contenido, el tuyo lleva el sufijo `-manual`.

## Por dónde empezar
- `README.md` — índice de páginas
- `DESIGN.md` + `tokens/` — design system de todo el sitio
- `animations/` — @keyframes, transiciones y estados hover de todo el sitio
- `pages/NN-…/animations/recording/` — movimiento grabado de cada página, convertido a @keyframes y el.animate()
- `pages/NN-…/responsive/` — capturas y cambios a 375 / 768 / 810 / 1024 / 1200 / 1440 px
- `code/` y `sources/` — el código del sitio y los archivos fuente originales (source maps)
"""
files['FUSION.md'] = fusion.encode()
readme = files['README.md'].decode()
first, _, restr = readme.partition('\n')
files['README.md'] = f"{first}\n\n> Fusión del recorrido automático con tu captura manual de la home: ver `FUSION.md`.\n{restr}".encode()

dest = os.path.join(out_dir, name)
if os.path.exists(dest):
    shutil.rmtree(dest)
for rel, data in files.items():
    p = os.path.join(dest, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'wb') as f:
        f.write(data)
zpath = os.path.join(out_dir, f'{name}-xxcra99r.zip')
with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for rel in sorted(files):
        z.writestr(f'{name}/{rel}', files[rel])
print(json.dumps({'files': len(files), 'added': {k: len(v) for k, v in added.items()}, 'dup': dup, 'zip': os.path.getsize(zpath), 'home': H}, ensure_ascii=False, indent=1))
