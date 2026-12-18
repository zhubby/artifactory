/**
 * [INPUT]: 读取 Web 源码与 TypeScript 语法树。
 * [OUTPUT]: 拒绝原生 JSX 下拉和建议列表，并校验共享 Select 的隐藏表单控件。
 * [POS]: 在前端 CI 中执行下拉控件约束。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const formControl = join("components", "ui", "select.tsx");

function isHiddenFormControl(node) {
  const attributes = new Map();
  for (const attribute of node.attributes.properties) {
    if (ts.isJsxSpreadAttribute(attribute)) {
      attributes.clear();
    } else {
      attributes.set(attribute.name.getText(), attribute.initializer);
    }
  }
  const tabIndex = attributes.get("tabIndex");
  return attributes.has("data-select-native")
    && attributes.get("className")?.getText() === '"select-native"'
    && attributes.get("aria-hidden")?.getText() === '"true"'
    && tabIndex?.getText() === "{-1}";
}

for (const entry of readdirSync(sourceRoot, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || ![".tsx", ".jsx"].includes(extname(entry.name))) continue;
  const path = join(entry.parentPath, entry.name);
  const relativePath = relative(sourceRoot, path);
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);

  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      const tag = node.tagName.text;
      let replacement;
      if (tag === "select" && (relativePath !== formControl || !isHiddenFormControl(node))) {
        replacement = "Select from @/components/ui/select";
      }
      if (tag === "datalist") replacement = "Combobox from @/components/ui/combobox";
      if (replacement) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        console.error(`src/${relativePath}:${line + 1}:${character + 1}: Replace native <${tag}> with ${replacement}.`);
        process.exitCode = 1;
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
}
