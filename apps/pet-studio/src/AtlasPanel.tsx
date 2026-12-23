import { useEffect, useRef, useState } from 'react';

interface AtlasStateMeta {
  fps?: number;
  loop?: boolean;
  frames: number;
  frameStart: number;
}

interface AtlasManifest {
  format: string;
  formatVersion: number;
  packId: string;
  skinId: string | null;
  atlas: {
    file: string;
    format: string;
    lossless: boolean;
    width: number;
    height: number;
    columns: number;
    rows: number;
    layout: string;
    frameSize: { w: number; h: number };
    padding: number;
  };
  frameCount: number;
  states: Record<string, AtlasStateMeta>;
  frames: Array<{
    index: number;
    state: string;
    stateIndex: number;
    x: number;
    y: number;
    w: number;
    h: number;
  }>;
  source?: { inputBytes?: number; outputBytes?: number; sheetCount?: number };
}

interface ComposeResult {
  ok: boolean;
  imageUrl: string;
  manifestUrl: string;
  output: { webp: string; json: string };
  manifest: AtlasManifest;
  log: string;
}

interface Props {
  packId: string;
  skinId: string | null;
  atlasMode: boolean;
}

const mb = (n: number | undefined): string => `${((n ?? 0) / 1048576).toFixed(2)} MB`;

export default function AtlasPanel({ packId, skinId, atlasMode }: Props) {
  const [layout, setLayout] = useState<'packed' | 'state-rows'>('packed');
  const [columns, setColumns] = useState<'auto' | number>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ComposeResult | null>(null);
  const [selectedState, setSelectedState] = useState('');
  const [atlasImage, setAtlasImage] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    setResult(null);
    setSelectedState('');
    setAtlasImage(null);
    setError('');
  }, [packId, skinId]);

  useEffect(() => {
    if (!result) return;
    let alive = true;
    const img = new Image();
    img.onload = () => { if (alive) setAtlasImage(img); };
    img.onerror = () => { if (alive) setError('合并图集加载失败'); };
    img.src = result.imageUrl;
    return () => { alive = false; };
  }, [result]);

  useEffect(() => {
    if (!result) return;
    setSelectedState((current) => current || Object.keys(result.manifest.states)[0] || '');
  }, [result]);

  useEffect(() => {
    const c = canvasRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx || !result || !atlasImage) return;
    const atlas = result.manifest.atlas;
    const width = 1000;
    const height = Math.round((atlas.height / atlas.width) * width);
    c.width = width;
    c.height = height;
    const scale = width / atlas.width;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(atlasImage, 0, 0, atlas.width, atlas.height, 0, 0, width, height);
    if (!selectedState) return;
    for (const frame of result.manifest.frames) {
      if (frame.state !== selectedState) continue;
      ctx.fillStyle = 'rgba(255, 157, 77, 0.16)';
      ctx.fillRect(frame.x * scale, frame.y * scale, frame.w * scale, frame.h * scale);
      ctx.strokeStyle = '#ff9d4d';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        frame.x * scale + 0.75,
        frame.y * scale + 0.75,
        frame.w * scale - 1.5,
        frame.h * scale - 1.5,
      );
    }
  }, [atlasImage, result, selectedState]);

  const compose = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/__atlas/compose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId, skinId, layout, columns }),
      });
      const payload = await res.json().catch(() => null) as (ComposeResult & { error?: string }) | null;
      if (!res.ok || !payload?.ok) {
        throw new Error(payload?.error || `生成失败（${res.status}）`);
      }
      setResult(payload);
      setAtlasImage(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const manifest = result?.manifest;
  const states = manifest ? Object.entries(manifest.states) : [];
  const current = manifest && selectedState ? manifest.states[selectedState] : undefined;
  const cli = [
    'python3 tools/assets/compose_atlas.py',
    `--pack ${packId}`,
    skinId ? `--skin ${skinId}` : '',
    `--layout ${layout}`,
    columns === 'auto' ? '' : `--columns ${columns}`,
  ].filter(Boolean).join(' ');

  if (atlasMode) {
    return (
      <main className="atlas-panel">
        <section className="atlas-empty">
          <div className="atlas-empty-title">当前包已经是单图集</div>
          <p>
            {packId}{skinId ? ` / 皮肤 ${skinId}` : ''} 走的是
            <code>sprites/atlas.webp</code> + <code>sprites/atlas.json</code> 单图集格式，
            无需再把分状态 sheet 合并一次。本页只用于旧的分状态 sheet 宠物包。
          </p>
          <p>动画播放和逐状态帧坐标请回到顶部「动画预览」查看。</p>
        </section>
      </main>
    );
  }

  return (
    <main className="atlas-panel">
      <section className="atlas-intro">
        <div>
          <div className="section-title">单图集合并 · 实验工具</div>
          <p>
            把当前包的逐动作 sheet 合并成一张无损 WebP，并生成一个 atlas.json
            记录所有帧坐标。这里只产出到 <code>work/atlas/</code>，不改现有 pack 与运行时格式。
          </p>
        </div>
        <div className="atlas-controls">
          <label>
            排布
            <select value={layout} onChange={(e) => setLayout(e.target.value as 'packed' | 'state-rows')}>
              <option value="packed">连续紧凑（省面积）</option>
              <option value="state-rows">每个状态另起一行</option>
            </select>
          </label>
          <label>
            列数
            <select
              value={columns}
              onChange={(e) => setColumns(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
            >
              <option value="auto">自动（接近方形）</option>
              {[10, 16, 20, 24, 32].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {import.meta.env.DEV ? (
            <button className="primary-btn" disabled={busy} onClick={() => { void compose(); }}>
              {busy ? '正在合并…' : result ? '重新生成' : '生成单图集'}
            </button>
          ) : (
            <span className="dev-only">构建产物里不提供生成接口，请用下面的 CLI</span>
          )}
        </div>
      </section>

      {error && <div className="atlas-error">{error}</div>}

      {!import.meta.env.DEV && (
        <section className="atlas-intro">
          <p>
            单图集生成本身依赖本机 Pillow 与开发服务器；在 <code>pnpm studio</code> 里点按钮即可，
            也可以在仓库根执行：<code>{cli}</code>
          </p>
        </section>
      )}

      {!result && import.meta.env.DEV && (
        <section className="atlas-empty">
          <div className="atlas-empty-title">还没有生成单图集</div>
          <p>
            当前包 <b>{packId}</b>{skinId ? ` / 皮肤 ${skinId}` : ''}。选择排布和列数后生成，
            生成完可以逐状态高亮检查帧位置。
          </p>
          <p>
            <code>{cli}</code>
          </p>
        </section>
      )}

      {result && manifest && (
        <>
          <section className="atlas-metrics">
            <div><span>图集</span><b>{manifest.atlas.width}×{manifest.atlas.height}</b></div>
            <div><span>网格</span><b>{manifest.atlas.columns} 列 × {manifest.atlas.rows} 行</b></div>
            <div><span>状态 / 帧</span><b>{states.length} / {manifest.frameCount}</b></div>
            <div><span>输入 → 输出</span><b>{mb(manifest.source?.inputBytes)} → {mb(manifest.source?.outputBytes)}</b></div>
            <div><span>布局</span><b>{manifest.atlas.layout}</b></div>
          </section>

          <section className="atlas-output">
            <div>
              已写入 <code>{result.output.webp}</code> 与 <code>{result.output.json}</code>
            </div>
            <div className="atlas-downloads">
              <a className="primary-btn" href={result.imageUrl} download={`${packId}-atlas.webp`}>下载 WebP</a>
              <a className="link-btn" href={result.manifestUrl} download={`${packId}-atlas.json`}>下载 atlas.json</a>
            </div>
          </section>

          <div className="atlas-body">
            <aside className="atlas-states">
              <div className="section-title">状态索引</div>
              {states.map(([name, meta]) => (
                <button
                  key={name}
                  className={`state-btn ${name === selectedState ? 'active' : ''}`}
                  onClick={() => setSelectedState(name)}
                >
                  <span className="st-name">{name}</span>
                  <span className="st-meta">
                    {meta.frames} 帧 · 起始 #{meta.frameStart}{meta.fps ? ` · ${meta.fps}fps` : ''}
                  </span>
                </button>
              ))}
            </aside>

            <div className="atlas-canvas-wrap">
              <div className="section-title">
                合并结果 · 高亮 {selectedState || '-'}
                {current ? `（帧 ${current.frameStart}–${current.frameStart + current.frames - 1}）` : ''}
              </div>
              <canvas ref={canvasRef} className="atlas-result-canvas" />
            </div>
          </div>
        </>
      )}

      <section className="atlas-cli">
        <div className="section-title">命令行（像素校验版）</div>
        <code>{cli}</code>
        <p>脚本编码后会逐帧回读单张 WebP 并与原 manifest 的 sha256 对账，失败会直接退出。</p>
      </section>
    </main>
  );
}
