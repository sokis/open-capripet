import type { PetApi } from '@xpet/contracts' with { 'resolution-mode': 'import' };

// 桌面运行时全局类型声明：renderer 通过 preload/IIFE 注入到 window 的对象。
// petAPI 直接使用契约真源；其余注入模块保留渐进式类型基线，后续按模块收紧。

declare global {
  interface Window {
    petAPI: PetApi;
    // 面板/渲染器 IIFE 挂载到 window 的模块工厂与实例
    panelExtensions: any;
    PanelActivity: any; PanelData: any; PanelDiscover: any; PanelFeatureMap: any;
    PanelMemory: any; PanelModels: any; PanelPackActions: any; PanelPortraits: any;
    PanelRoutines: any; PanelRules: any; PanelSkills: any; PanelStories: any;
    PetAwareness: any; PetBehavior: any; PetMood: any; PetMotion: any;
    PetRenderer: any; PetRuntime: any; PetTelemetry: any; PetViewport: any;
    PluginCenter: any;
    createChatUI: any; createPanelNav: any; createPanelViews: any; createWeatherFX: any;
    // 门禁/调试钩子
    __petDebug: any; __assistantDebug: any; __petTelemetry: any;
    __petGrab: any; __petViewHash: any; __petViewport: any; __petWeatherPixels: any;
    __THREE__: any;
    // 动态挂载兜底（新增注入点不必每次改这里）
    [key: string]: any;
  }

  // dist/vendor/renderer/pet-kernel.js 用 IIFE 挂的全局变量
  const PetKernel: any;
  // dist/vendor/renderer/three.min.js 挂的全局变量
  const THREE: any;
}

export {};
