// Construit le banc d'essai de l'encre en une seule page HTML : node scripts/encre-demo.mjs sortie.html
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'

const { build } = createRequire(new URL('../apps/server/package.json', import.meta.url))('esbuild')
const { outputFiles } = await build({
  stdin: { contents: `import { mountInkLab } from './inklab.ts'; mountInkLab(document.body)`, resolveDir: 'apps/web/src', loader: 'ts' },
  bundle: true, write: false, format: 'iife', target: 'safari16',
})
const css = readFileSync('apps/web/src/inklab.css', 'utf8')
writeFileSync(process.argv[2] ?? 'encre.html', `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>Essai du stylet Seedmancer</title>
<meta name="claude:search" content="Banc d'essai d'écriture au stylet pour iPad et autres tablettes. On y écrit sur des pages lignées, quadrillées ou blanches avec un stylo, un surligneur et une gomme, puis on lit les mesures de délai. Fond vert sombre et papier blanc. Prototype d'encre, cahier manuscrit, test Apple Pencil.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@500..700&display=swap">
<style>
html, body { height: 100%; margin: 0; background: #0e3b32; overflow: hidden; overscroll-behavior: none; }
* { box-sizing: border-box; }
${css}</style>
</head>
<body>
<script>
${outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>
</body>
</html>
`)
