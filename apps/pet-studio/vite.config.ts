import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { atlasToolPlugin } from './atlas-dev.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const packsRoot = resolve(here, '../../packs');

/** 递归复制 packs，跳过名为 source 的目录（构建输入，不进 studio dist / 不由 dev 暴露）。 */
function copyPacksFiltered(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    if (name === 'source') continue;
    const from = join(src, name);
    const to = join(dest, name);
    const st = statSync(from);
    if (st.isDirectory()) copyPacksFiltered(from, to);
    else cpSync(from, to);
  }
}

function packsPublicNoSource(): Plugin {
  return {
    name: 'xpet-packs-public-no-source',
    configureServer(server) {
      // 开发态：用手写静态服务代替 publicDir，拒绝 **/source/**
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] || '';
        if (/\/source(?:\/|$)/i.test(url)) {
          res.statusCode = 404;
          res.end('source/ is build input and is not served');
          return;
        }
        next();
      });
      // sirv-like: let Vite's public handling be off; serve packs ourselves for non-source
      server.middlewares.use(async (req, res, next) => {
        try {
          const raw = (req.url || '/').split('?')[0] ?? '/';
          const rel = decodeURIComponent(raw).replace(/^\/+/, '');
          if (!rel || rel.includes('\0') || rel.split('/').includes('..')) return next();
          // 只接管 packs 下真实存在的路径；其余交给 Vite/SPA
          const abs = resolve(packsRoot, rel);
          if (!abs.startsWith(packsRoot + '/') && abs !== packsRoot) return next();
          if (abs.split(/[/\\]/).includes('source')) {
            res.statusCode = 404;
            res.end('source/ is build input and is not served');
            return;
          }
          if (!existsSync(abs) || statSync(abs).isDirectory()) return next();
          // 交给 Vite 内置 send：用 server.middlewares 最简读文件
          const { createReadStream } = await import('node:fs');
          const { extname } = await import('node:path');
          const types: Record<string, string> = {
            '.json': 'application/json; charset=utf-8',
            '.png': 'image/png',
            '.svg': 'image/svg+xml',
            '.txt': 'text/plain; charset=utf-8',
            '.md': 'text/plain; charset=utf-8',
          };
          res.setHeader('Content-Type', types[extname(abs).toLowerCase()] || 'application/octet-stream');
          createReadStream(abs).pipe(res);
        } catch {
          next();
        }
      });
    },
    writeBundle(_opts, _bundle) {
      const outDir = resolve(here, 'dist');
      if (!existsSync(packsRoot)) return;
      copyPacksFiltered(packsRoot, outDir);
    },
  };
}

export default defineConfig({
  plugins: [react(), atlasToolPlugin(), packsPublicNoSource()],
  resolve: {
    // contracts 直接吃 TS 源码，省掉「改一个类型要先 build 一次包」的摩擦
    alias: {
      '@xpet/contracts': resolve(here, '../../packages/contracts/src/index.ts'),
      '@xpet/pet-spec': resolve(here, '../../packages/pet-spec/src/index.ts'),
    },
  },
  // 不用 raw packs/ 作 publicDir：其中含 packs/<id>/source 构建输入（与 .app 的 ignore_patterns("source") 同规则）。
  publicDir: false,
  build: {
    outDir: 'dist',
    target: 'es2022',
    emptyOutDir: true,
  },
  server: {
    port: 5273,
  },
});
