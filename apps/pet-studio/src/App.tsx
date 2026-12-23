import { useCallback, useEffect, useRef, useState } from 'react';
import { MOVING_STATES, isPetState, type PetState } from '@xpet/contracts';
import { drawSpriteFrame, loadSprites, shouldFlip, type LoadedSprites } from './sprite.ts';
import AtlasPanel from './AtlasPanel.tsx';

// 深链：?state=dash&dir=-1&playing=0，方便素材验收直接定位到某一帧/朝向，
// 也让自动化可以拿两张确定性的截图做像素比对。
const params = new URLSearchParams(window.location.search);
const initialState: PetState = isPetState(params.get('state') ?? '')
  ? (params.get('state') as PetState)
  : 'walk';
const initialDir: 1 | -1 = params.get('dir') === '-1' ? -1 : 1;
const initialPlaying = params.get('playing') !== '0';
const initialView: 'states' | 'atlas' = params.get('view') === 'atlas' ? 'atlas' : 'states';

const Icon = ({ name }: { name: 'play' | 'pause' | 'prev' | 'next' }) => {
  const paths: Record<string, string> = {
    play: 'M8 5v14l11-7z',
    pause: 'M6 5h4v14H6zm8 0h4v14h-4z',
    prev: 'M6 5h2v14H6zm12 0v14l-9-7z',
    next: 'M16 5h2v14h-2zM6 5v14l9-7z',
  };
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d={paths[name]} fill="currentColor" />
    </svg>
  );
};

export default function App() {
  const [loaded, setLoaded] = useState<LoadedSprites | null>(null);
  const [error, setError] = useState('');
  const [state, setState] = useState<PetState>(initialState);
  const [playing, setPlaying] = useState(initialPlaying);
  const [frame, setFrame] = useState(0);
  const [dir, setDir] = useState<1 | -1>(initialDir);
  const [speed, setSpeed] = useState(1);
  const [showAtlas, setShowAtlas] = useState(true);
  const [fallbackNote, setFallbackNote] = useState('');
  const [view, setView] = useState<'states' | 'atlas'>(initialView);

  const previewRef = useRef<HTMLCanvasElement>(null);
  const atlasRef = useRef<HTMLCanvasElement>(null);
  const acc = useRef(0);
  const last = useRef(0);
  const raf = useRef(0);

  useEffect(() => {
    let alive = true;
    loadSprites()
      .then((v) => { if (alive) setLoaded(v); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, []);

  const sheet = loaded?.manifest.sheets[state];
  const meta = loaded?.manifest.states[state];
  const frames = sheet?.frames ?? [];
  const frameMeta = frames[Math.min(frame, Math.max(0, frames.length - 1))];
  const fps = Math.max(1, (meta?.fps ?? 20) * speed);
  const mirror = meta?.mirrorOnMove ?? (MOVING_STATES as readonly PetState[]).includes(state);
  const flip = shouldFlip(meta?.facing ?? 'front', mirror, dir);

  const stepBy = useCallback((delta: number) => {
    setFrame((f) => {
      const n = frames.length || 1;
      return meta?.loop ? (f + delta + n) % n : Math.min(n - 1, Math.max(0, f + delta));
    });
  }, [frames.length, meta?.loop]);

  // 播放时钟：按 manifest 里的 fps 推进，不另造一套节奏（v17 的教训）
  useEffect(() => {
    if (!loaded || !playing || frames.length === 0 || view !== 'states') return;
    last.current = performance.now();
    const tick = (now: number) => {
      const dt = now - last.current;
      last.current = now;
      acc.current += dt;
      const stepMs = 1000 / fps;
      if (acc.current >= stepMs) {
        const advance = Math.floor(acc.current / stepMs);
        acc.current %= stepMs;
        setFrame((f) => {
          const n = frames.length;
          return meta?.loop ? (f + advance) % n : Math.min(n - 1, f + advance);
        });
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [loaded, playing, fps, frames.length, meta?.loop, view]);

  useEffect(() => { setFrame(0); acc.current = 0; }, [state]);

  // 深链 state 不在当前包内时回退到第一个状态，避免停在空白的非法状态。
  useEffect(() => {
    if (loaded && !loaded.pack.animations[state]) {
      const first = Object.keys(loaded.pack.animations)[0] as PetState | undefined;
      if (first) {
        setState(first);
        setFallbackNote(`已回退到 ${first}`);
      }
    }
  }, [loaded, state]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (view !== 'states') return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.code === 'ArrowLeft') stepBy(-1);
      if (e.code === 'ArrowRight') stepBy(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepBy, view]);

  // 预览：从 sheet 裁当前帧 rect 再按方向镜像
  useEffect(() => {
    const c = previewRef.current;
    const ctx = c?.getContext('2d');
    const img = loaded?.images.get(state);
    if (!c || !ctx || !img || !frameMeta) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save();
    if (flip) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
    drawSpriteFrame(ctx, img, frameMeta, c.width, c.height);
    ctx.restore();
  }, [loaded, state, frameMeta, flip]);

  // atlas 全景 + 当前帧高亮
  useEffect(() => {
    const c = atlasRef.current;
    const ctx = c?.getContext('2d');
    const img = loaded?.images.get(state);
    if (!c || !ctx || !img || !sheet || !frameMeta || !showAtlas) return;
    const scale = c.width / sheet.width;
    const h = Math.max(1, Math.round(sheet.height * scale));
    if (c.height !== h) c.height = h;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, sheet.width, sheet.height, 0, 0, c.width, h);
    ctx.strokeStyle = '#ff9d4d';
    ctx.lineWidth = 2;
    ctx.strokeRect(frameMeta.x * scale, frameMeta.y * scale,
      frameMeta.w * scale, frameMeta.h * scale);
  }, [loaded, state, sheet, frameMeta, showAtlas]);

  if (error) {
    return (
      <div className="fatal">
        <h1>素材台启动失败</h1>
        <p>{error}</p>
        <code>pnpm sprites:build &amp;&amp; pnpm studio</code>
      </div>
    );
  }
  if (!loaded) return <div className="fatal"><p>正在载入雪碧图契约…</p></div>;

  const m = loaded.manifest;
  const states = Object.keys(loaded.pack.animations) as PetState[];
  const totalFrames = Object.values(m.sheets).reduce((n, s) => n + s.frames.length, 0);
  const declared = meta?.facing ?? '-';
  const measured = meta?.facingMeasured ?? null;
  const mismatch = measured !== null && declared !== measured;

  return (
    <div className="app">
      <header className="top">
        <div>
          <h1>小羯 · 雪碧图素材台</h1>
          <p>Monorepo / Vite / React · sprite contract v{m.schemaVersion}</p>
        </div>
        <div className="badges">
          <span className="badge ok">契约校验通过</span>
          <span className="badge">pack {m.source?.packId ?? loaded.pack.id}{loaded.skinId ? ` / 皮肤 ${loaded.skinId}` : ''}</span>
          <span className="badge">config v{m.source?.configVersion ?? loaded.pack.runtimeConfigVersion}</span>
          <span className="badge">{Object.keys(m.sheets).length} 状态</span>
          <span className="badge">{totalFrames} 帧</span>
        </div>
      </header>

      <nav className="view-tabs">
        <button className={view === 'states' ? 'on' : ''} onClick={() => setView('states')}>
          动画预览
        </button>
        <button className={view === 'atlas' ? 'on' : ''} onClick={() => setView('atlas')}>
          单图集打包
        </button>
      </nav>

      {view === 'atlas' ? (
        <AtlasPanel packId={loaded.pack.id} skinId={loaded.skinId} atlasMode={loaded.atlasMode} />
      ) : (
      <div className="layout">
        <aside className="states">
          <div className="section-title">动画状态</div>
          {states.map((st) => {
            const it = m.states[st];
            const moving = it?.mirrorOnMove ?? (MOVING_STATES as readonly PetState[]).includes(st);
            return (
              <button
                key={st}
                className={`state-btn ${st === state ? 'active' : ''}`}
                onClick={() => { setFallbackNote(''); setState(st); }}
              >
                <span className="st-name">{st}</span>
                <span className="st-meta">{it?.frames ?? 0} 帧 · {it?.fps ?? 0}fps{moving ? ' · 移动' : ''}</span>
              </button>
            );
          })}
        </aside>

        <main className="stage">
          <div className="preview-wrap">
            <canvas ref={previewRef} width={320} height={320} className="preview" />
            <div className="preview-tag">
              {state} · 帧 {frameMeta?.index ?? 0}/{frames.length - 1}
              {flip ? ' · 已镜像朝右' : ''}
              {fallbackNote ? ` · ${fallbackNote}` : ''}
            </div>
          </div>

          <div className="controls">
            <button className="icon-btn" onClick={() => stepBy(-1)} title="上一帧"><Icon name="prev" /></button>
            <button className="icon-btn primary" onClick={() => setPlaying((p) => !p)}
              title={playing ? '暂停' : '播放'}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <button className="icon-btn" onClick={() => stepBy(1)} title="下一帧"><Icon name="next" /></button>
            <span className="sep" />
            <div className="seg">
              <button className={dir === -1 ? 'on' : ''} onClick={() => setDir(-1)}>向左游</button>
              <button className={dir === 1 ? 'on' : ''} onClick={() => setDir(1)}>向右游</button>
            </div>
            <label className="speed">
              速度 <input type="range" min="0.25" max="2" step="0.25" value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))} />
              <b>{speed.toFixed(2)}×</b>
            </label>
          </div>

          {showAtlas && (
            <div className="atlas">
              <div className="section-title">
                Sprite sheet · {sheet?.file}
                <button className="link" onClick={() => setShowAtlas(false)}>收起</button>
              </div>
              <canvas ref={atlasRef} width={640} className="atlas-canvas" />
            </div>
          )}
          {!showAtlas && (
            <button className="link show-atlas" onClick={() => setShowAtlas(true)}>展开 sprite sheet</button>
          )}
        </main>

        <aside className="meta">
          <div className="section-title">契约元数据</div>
          <dl>
            <dt>fps / loop</dt><dd>{meta?.fps} / {meta?.loop ? '循环' : '单次'}</dd>
            <dt>priority</dt><dd>{meta?.priority}</dd>
            <dt>帧数 / 列数</dt><dd>{frames.length} / {sheet?.columns ?? m.columns}</dd>
            <dt>帧尺寸</dt><dd>{m.frameSize.w}×{m.frameSize.h} RGBA</dd>
            <dt>sheet</dt><dd>{sheet?.width}×{sheet?.height}</dd>
            <dt>配置 facing</dt><dd>{declared}</dd>
            <dt>像素实测 facing</dt><dd className={mismatch ? 'warn' : ''}>{measured ?? '未提供'}</dd>
            <dt>尾-身偏移</dt><dd>{typeof meta?.tailBiasPx === 'number' ? `${meta.tailBiasPx.toFixed(2)} px` : '未提供'}</dd>
            <dt>按方向镜像</dt><dd>{mirror ? '是（移动状态）' : '否（站定动作）'}</dd>
            {meta?.moveSpeed !== undefined && <><dt>moveSpeed</dt><dd>{meta.moveSpeed}</dd></>}
            {meta?.swim && <><dt>stridePx</dt><dd>{meta.swim.stridePx}</dd></>}
            {meta?.swim && <><dt>strokes/loop</dt><dd>{meta.swim.strokesPerLoop}</dd></>}
            <dt>当前 rect</dt><dd>{frameMeta ? `${frameMeta.x},${frameMeta.y} ${frameMeta.w}×${frameMeta.h}` : '-'}</dd>
            <dt>源帧</dt><dd className="mono">{frameMeta?.source ?? '-'}</dd>
            <dt>sha256</dt><dd className="mono small">{frameMeta?.sha256.slice(0, 16) ?? '-'}…</dd>
          </dl>
          {mismatch && (
            <p className="note">
              该状态配置标 <b>{declared}</b>、像素实测 <b>{measured}</b>：
              站定动作不按移动方向镜像，属于设计意图；manifest 同时保留两套值，避免以后误改。
            </p>
          )}
          <div className="digest">
            <span>源帧摘要</span>
            <code>{m.source?.digest?.slice(0, 20) ?? '-'}…</code>
            {!m.source && <span>合并产物无单一来源摘要</span>}
          </div>
        </aside>
      </div>
      )}

      <footer>
        <span>生成：<code>pnpm sprites:build</code> · 校验：<code>pnpm sprites:check</code></span>
        <span>深链：<code>?pack=capricorn&amp;state=walk</code></span>
        <span>皮肤深链：<code>?pack=test-pixel&amp;skin=alt&amp;state=idle</code>（alt 属于 test-pixel，修改后刷新）</span>
      </footer>
    </div>
  );
}
