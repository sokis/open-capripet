# test-pixel 测试包

这是 **dev fixture**（开发测试夹具），仅用于 `packages/pet-core/src/test-pixel.test.ts` 等测试，验证 manifest、角色与回退链不依赖 15 状态全集。

- 只有 4 个动作：`idle` / `walk` / `drag` / `drop`。
- 基础 `sprites/manifest.json` 与 4 张 sheet 由 `pnpm sprites:fixture` 生成；
- `skins/alt/sprites/` 是只覆盖 `idle` 的部分 manifest，用于验证皮肤合并；
- test-pixel 不进交付包：桌面打包当前仍拷贝 `apps/desktop/runtime/assets` 与 `packages/pet-assets/sprites`，Task 13 迁移后才只带 `packs/capricorn`。
