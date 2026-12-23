import contract from '../gate-contract.json';

/**
 * 桌面端运行时单一路径契约。
 *
 * 当前阶段刻意保留两段：
 *  - apps/desktop/runtime/ 是已经过 G1-G4 验证的稳定 CJS 运行时（npm 安装的 Electron.app 在其 node_modules）；
 *  - packages/ 与 apps/ 是新的标准工程层。
 * 宿主已在 apps/desktop/runtime；后续把 main/preload/renderer 逐个 TS 化后，legacyRoot 命名可再收。
 */
export const DESKTOP_RUNTIME = {
  legacyRoot: '../../apps/desktop/runtime',
  mainEntry: '../../apps/desktop/runtime/src/main.js',
  rendererEntry: '../../apps/desktop/runtime/src/renderer/index.html',
  looseFrames: '../../packs/capricorn/source',
  configJson: '../../apps/desktop/runtime/src/renderer/config.json',
  profileJson: '../../packs/capricorn/source/pet-profile.json',
  packsRoot: '../../packs',
  capricornPack: '../../packs/capricorn',
  capricornSprites: '../../packs/capricorn/sprites',
  environmentsRoot: '../../envs', // Task 18 创建
  vendorCjs: '../../apps/desktop/runtime/dist/vendor/pet-core.cjs',
  buildScript: '../../tools/build/build_app.py',
  appBundle: contract.app,
} as const;

export const GATE_FLAGS = contract.flags;
export type GateFlag = (typeof contract.flags)[number];
