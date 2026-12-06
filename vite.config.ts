import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function pwaPrecacheManifestPlugin(): Plugin {
  return {
    name: 'pwa-precache-manifest',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assets: string[] = ['./', './manifest.webmanifest'];
      const walk = (dir: string, relBase = '') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            walk(path.join(dir, entry.name), rel);
          } else if (
            entry.name !== 'sw.js' &&
            entry.name !== 'index.html' &&
            entry.name !== '_headers' &&
            !entry.name.endsWith('.map')
          ) {
            const webPath = `./${rel}`;
            if (!assets.includes(webPath)) {
              assets.push(webPath);
            }
          }
        }
      };
      walk(distDir);

      let swContent = fs.readFileSync(swPath, 'utf8');
      swContent = swContent.replace(
        '/*__PRECACHE_ASSETS__*/[]',
        JSON.stringify(assets, null, 2)
      );
      swContent = swContent.replace(
        '__CACHE_VERSION__',
        `tavla-v1-${Date.now().toString(36)}`
      );
      fs.writeFileSync(swPath, swContent, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  worker: {
    format: 'es',
  },
  plugins: [pwaPrecacheManifestPlugin()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
