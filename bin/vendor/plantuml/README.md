# PlantUML 语法引擎

`syntax.js.gz` 随 CodeSpec 发布，包含 PlantUML 1.2026.10 的 JavaScript 语法检查函数和内置主题。两个上游包均以 MIT 许可发布，原始许可保存在本目录。

| 输入文件 | 固定版本 | SHA-256 |
| --- | --- | --- |
| `engine.js` | [@plantuml/mcp-js 0.2.4](https://www.npmjs.com/package/@plantuml/mcp-js/v/0.2.4) | `b465cf167db9822e9a6032ec16d4a0f2e8a1cb10f62b4e54b7073aaa94cfb485` |
| `themes.js` | [@plantuml/core 1.2026.10](https://www.npmjs.com/package/@plantuml/core/v/1.2026.10) | `6b6d2ef1590a29dfc24c1462b56dfd3b31757724da3627af5ea15dc1e991bb6d` |

维护者可在空目录运行以下命令重建该文件。更新版本时，同步替换两个许可文件并运行 `test/cli-e2e/check-plantuml.test.ts`。

上游 JavaScript 引擎会优先尝试上一张图用过的解析器。入口在每次校验前调用上游已有的重置函数，让相同文本单独检查和批量检查时得到相同的图类型和诊断。重建时仅在输入文件的副本中导出该函数。[上游图类型选择逻辑](https://github.com/plantuml/plantuml/blob/v1.2026.10/src/main/java/net/sourceforge/plantuml/teavm/js/PSystemBuilderJs.java#L119-L125)

```sh
npm pack @plantuml/mcp-js@0.2.4 @plantuml/core@1.2026.10 --ignore-scripts
mkdir mcp-js core
tar -xf plantuml-mcp-js-0.2.4.tgz -C mcp-js
tar -xf plantuml-core-1.2026.10.tgz -C core
cp mcp-js/package/engine.js engine-with-reset.mjs
printf '\nexport { nsp_EmbeddedDiagram_resetBuilder as resetDiagramType };\n' >> engine-with-reset.mjs
cat > syntax-entry.mjs <<'JS'
import './core/package/themes.js';
import { checkSyntax as parse, resetDiagramType } from './engine-with-reset.mjs';
export function checkSyntax(source) {
  resetDiagramType();
  return parse(source);
}
JS
npx --yes esbuild@0.27.7 syntax-entry.mjs --bundle --platform=neutral --target=es2020 --format=iife --global-name=PlantUML --minify --legal-comments=inline --outfile=plantuml-syntax.js
node --input-type=module -e "import { readFileSync, writeFileSync } from 'node:fs'; import { gzipSync } from 'node:zlib'; writeFileSync('syntax.js.gz', gzipSync(readFileSync('plantuml-syntax.js'), { level: 9 }));"
cp mcp-js/package/LICENSE LICENSE-engine.txt
cp core/package/LICENSE LICENSE-themes.txt
```
