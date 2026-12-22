// node profile/preview.mjs            serves the README in light and dark on http://localhost:4173
// node profile/preview.mjs --out x.html   writes the same page as one standalone file
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const ROOT = new URL('../', import.meta.url);

async function page(inline) {
  const readme = await readFile(new URL('README.md', ROOT), 'utf8');
  const light = readme.replace(/<source[^>]*>/g, '');
  const dark = readme.replace(/<source [^>]*srcset="([^"]+)"[^>]*><img src="[^"]+"/g, '<img src="$1"');
  let html = `<!doctype html><meta charset="utf-8"><title>Profile README preview</title>
<style>
body{margin:0;padding:24px;background:#8b949e;display:flex;flex-wrap:wrap;gap:24px;justify-content:center;align-items:flex-start;font:14px system-ui}
section{width:846px;padding:24px;border-radius:8px;background:#fff;color:#1f2328}
section.dark{background:#0d1117;color:#e6edf3}
h2{margin:0 0 16px;font-size:14px}p{margin:0 0 16px}img{max-width:100%;vertical-align:middle}
</style>
<section><h2>Light</h2>${light}</section><section class="dark"><h2>Dark</h2>${dark}</section>`;
  if (inline) {
    for (const [match, path] of [...html.matchAll(/src="(profile\/cards\/[\w-]+\.svg)"/g)]) {
      const svg = await readFile(new URL(path, ROOT));
      html = html.replace(match, `src="data:image/svg+xml;base64,${svg.toString('base64')}"`);
    }
  }
  return html;
}

const out = process.argv.indexOf('--out');
if (out > -1) {
  await writeFile(process.argv[out + 1], await page(true));
} else {
  const port = Number(process.env.PORT) || 4173;
  createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    try {
      if (pathname === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await page(false));
      } else if (/^\/profile\/cards\/[\w-]+\.svg$/.test(pathname)) {
        const svg = await readFile(new URL(`.${pathname}`, ROOT));
        response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(svg);
      } else {
        response.writeHead(404).end('Not found');
      }
    } catch (error) {
      console.error(error);
      response.writeHead(500).end('Preview failed. Run: npm run render');
    }
  }).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
}
