#!/usr/bin/env node
// clean-runtime-vendor.mjs — core:vendor 的前置清理（precore:vendor）。
// dist/vendor 是完全生成物；先清空再构建，避免已下线的旧产物或中断留下的 .tmp
// 留在目录里被 copy_payload 整个带进交付包。
import { rmSync } from 'node:fs';
import { relative } from 'node:path';
import { REPO, RUNTIME_VENDOR_DIR } from './runtime-vendor-paths.mjs';

rmSync(RUNTIME_VENDOR_DIR, { recursive: true, force: true });
console.log(`[vendor] clean ${relative(REPO, RUNTIME_VENDOR_DIR)}`);
