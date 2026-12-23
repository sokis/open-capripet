import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";

// pi-ai 的 provider 模型目录是 JSON（import ... with { type: "json" }）。
// 项目不额外引入 @rollup/plugin-json：这里把 JSON 转成默认导出即可。
function jsonModules() {
  return {
    name: "json-modules",
    transform(code, id) {
      if (!id.endsWith(".json")) return null;
      return { code: `export default ${code};`, map: null };
    },
  };
}

// 上游 OpenAI Agents 文件上传校验在本项目中不执行（只走 Ollama 的 openai-completions），
// 里面有几个与本项目无关的保留目录名和来源注释。剥掉这些未使用的字符串，避免把
// 第三方内部标识带进交付产物；只匹配这两类固定行，不触碰 provider 运行时代码。
function stripUnusedProviderHints() {
  return {
    name: "strip-unused-provider-hints",
    renderChunk(code) {
      return {
        code: code
          .replace(/^\s*root === '\.[^']+' \|\|\s*$/gm, "")
          .replace(/^\s*\/\/ These come from providers like .*$/gm, ""),
        map: null,
      };
    },
  };
}

export default {
  input: "src/index.mjs",
  output: {
    file: "dist/pi-agent.mjs",
    format: "esm",
    // pi-ai 的 lazy import 会产生多 chunk；内联成单文件，宿主只需 vendor 一个文件。
    inlineDynamicImports: true,
  },
  plugins: [jsonModules(), nodeResolve({ preferBuiltins: true }), commonjs(), stripUnusedProviderHints()],
  external: ["electron"],
};
