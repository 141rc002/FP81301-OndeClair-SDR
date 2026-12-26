import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  base: './',
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }

          // Keep only chat-uploaded assets explicitly referenced by the app in dist/
          const distAistudio = path.resolve(distDir, 'assets/aistudio');
          if (fs.existsSync(distAistudio)) {
            const referenced = new Set<string>();
            const scan = (dir: string): void => {
              for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                  scan(full);
                } else if (/\.(ts|tsx|js|jsx|html|css|json)$/i.test(entry.name)) {
                  const text = fs.readFileSync(full, 'utf8');
                  for (const m of text.matchAll(/assets\/aistudio\/([A-Za-z0-9._-]+)/g)) {
                    referenced.add(m[1]);
                  }
                }
              }
            };
            const srcDir = path.resolve(__dirname, 'src');
            if (fs.existsSync(srcDir)) scan(srcDir);
            const idxHtml = path.resolve(__dirname, 'index.html');
            if (fs.existsSync(idxHtml)) {
              const text = fs.readFileSync(idxHtml, 'utf8');
              for (const m of text.matchAll(/assets\/aistudio\/([A-Za-z0-9._-]+)/g)) {
                referenced.add(m[1]);
              }
            }
            for (const file of fs.readdirSync(distAistudio)) {
              if (!referenced.has(file)) {
                fs.rmSync(path.join(distAistudio, file), {force: true});
              }
            }
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    worker: {
      format: 'es' as const,
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
