import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';

const execFileAsync = promisify(execFile);
const here = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(here, '../..');
const ATLAS_ROOT = resolve(ROOT, 'work/atlas');
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
const MAX_BODY = 16 * 1024;

interface ComposeRequest {
  packId?: unknown;
  skinId?: unknown;
  columns?: unknown;
  layout?: unknown;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<ComposeRequest> {
  let raw = '';
  for await (const chunk of req) {
    raw += Buffer.from(chunk).toString('utf8');
    if (raw.length > MAX_BODY) throw new Error('请求体过大');
  }
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('请求体必须是对象');
    }
    return parsed as ComposeRequest;
  } catch (err) {
    throw new Error(`请求体不是合法 JSON：${err instanceof Error ? err.message : String(err)}`);
  }
}

function validateParams(body: ComposeRequest): {
  packId: string;
  skinId: string | null;
  columns: string;
  layout: 'packed' | 'state-rows';
} {
  const { packId, skinId, columns, layout } = body;
  if (typeof packId !== 'string' || !ID_PATTERN.test(packId)) {
    throw new Error('packId 非法');
  }
  if (!existsSync(resolve(ROOT, 'packs', packId, 'pack.json'))) {
    throw new Error(`包不存在：${packId}`);
  }
  if (skinId !== undefined && skinId !== null && skinId !== '') {
    if (typeof skinId !== 'string' || !ID_PATTERN.test(skinId)) throw new Error('skinId 非法');
  }
  if (columns !== undefined && columns !== 'auto') {
    if (typeof columns !== 'number' || !Number.isInteger(columns) || columns < 1 || columns > 256) {
      throw new Error('columns 必须是 auto 或 1–256 的整数');
    }
  }
  if (layout !== undefined && layout !== 'packed' && layout !== 'state-rows') {
    throw new Error('layout 必须是 packed 或 state-rows');
  }
  return {
    packId,
    skinId: typeof skinId === 'string' && skinId !== '' ? skinId : null,
    columns: columns === undefined ? 'auto' : String(columns),
    layout: layout === 'state-rows' ? 'state-rows' : 'packed',
  };
}

function atlasDir(packId: string, skinId: string | null): string {
  return skinId
    ? resolve(ATLAS_ROOT, packId, `skin-${skinId}`)
    : resolve(ATLAS_ROOT, packId);
}

function atlasUrl(packId: string, skinId: string | null, file: string, stamp: number): string {
  const params = new URLSearchParams({ pack: packId, file });
  if (skinId) params.set('skin', skinId);
  params.set('v', String(stamp));
  return `/__atlas-file?${params.toString()}`;
}

async function compose(body: ComposeRequest): Promise<unknown> {
  const params = validateParams(body);
  const outDir = atlasDir(params.packId, params.skinId);
  const python = process.env.XPET_PYTHON
    || (existsSync(resolve(ROOT, '.pet-venv/bin/python')) ? resolve(ROOT, '.pet-venv/bin/python') : 'python3');
  const args = [
    resolve(ROOT, 'tools/assets/compose_atlas.py'),
    '--pack', params.packId,
    '--out', outDir,
    '--layout', params.layout,
    '--columns', params.columns,
  ];
  if (params.skinId) args.push('--skin', params.skinId);
  try {
    const { stdout, stderr } = await execFileAsync(python, args, {
      cwd: ROOT,
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const manifestPath = resolve(outDir, 'atlas.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      atlas?: { width?: number; height?: number; columns?: number; rows?: number };
      frameCount?: number;
    };
    const stamp = Math.round(statSync(resolve(outDir, 'atlas.webp')).mtimeMs);
    return {
      ok: true,
      output: {
        webp: `work/atlas/${params.packId}${params.skinId ? `/skin-${params.skinId}` : ''}/atlas.webp`,
        json: `work/atlas/${params.packId}${params.skinId ? `/skin-${params.skinId}` : ''}/atlas.json`,
      },
      imageUrl: atlasUrl(params.packId, params.skinId, 'atlas.webp', stamp),
      manifestUrl: atlasUrl(params.packId, params.skinId, 'atlas.json', stamp),
      manifest,
      log: `${stdout}${stderr}`.trim(),
    };
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error((e.stderr || e.message || String(err)).trim());
  }
}

function serveAtlasFile(req: IncomingMessage, res: ServerResponse): boolean {
  const url = new URL(req.url || '/', 'http://localhost');
  const packId = url.searchParams.get('pack') || '';
  const skinId = url.searchParams.get('skin') || null;
  const file = url.searchParams.get('file') || '';
  if (!ID_PATTERN.test(packId) || (skinId !== null && !ID_PATTERN.test(skinId))) {
    sendJson(res, 400, { ok: false, error: '参数非法' });
    return true;
  }
  if (file !== 'atlas.webp' && file !== 'atlas.json') {
    sendJson(res, 404, { ok: false, error: '找不到图集文件' });
    return true;
  }
  const abs = resolve(atlasDir(packId, skinId), file);
  const rel = relative(ATLAS_ROOT, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    sendJson(res, 400, { ok: false, error: '参数非法' });
    return true;
  }
  if (!existsSync(abs)) {
    sendJson(res, 404, { ok: false, error: '图集尚未生成' });
    return true;
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', file.endsWith('.json')
    ? 'application/json; charset=utf-8'
    : 'image/webp');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(abs).pipe(res);
  return true;
}

export function atlasToolPlugin(): Plugin {
  return {
    name: 'xpet-atlas-tool',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url || '/').split('?')[0] || '/';
        try {
          if (pathname === '/__atlas/compose') {
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: '只接受 POST' });
              return;
            }
            const body = await readBody(req);
            sendJson(res, 200, await compose(body));
            return;
          }
          if (pathname === '/__atlas-file') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              sendJson(res, 405, { ok: false, error: '只接受 GET/HEAD' });
              return;
            }
            if (serveAtlasFile(req, res)) return;
          }
          next();
        } catch (err) {
          if (!res.headersSent) {
            sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          } else {
            next(err);
          }
        }
      });
    },
  };
}
