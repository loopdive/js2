// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9612) `const require = createRequire(import.meta.url)` in an ES module that loads JSON files with it, as css-tree
// does: each `require("./data.json")` becomes a default import. Reading a JSON file early cannot be observed.

import { ts } from "../ts-api.js";

const IMPORTS_CREATE = /^import\s*\{\s*createRequire\s*\}\s*from\s*["'](?:node:)?module["'];?$/;
const CREATES = /^(?:const|let|var)\s+require\s*=\s*createRequire\(\s*import\.meta\.url\s*\);?$/;

/** The JSON file that `call` requires. */
function requiredJson(call: ts.Node): string | undefined {
  if (!ts.isCallExpression(call) || call.arguments.length !== 1) return undefined;
  const [specifier] = call.arguments;
  return ts.isStringLiteral(specifier!) && specifier.text.endsWith(".json") ? specifier.text : undefined;
}

/** The text of `source` with imports for such calls, or undefined where it has none or `require` has another use. */
export function withJsonImports(source: ts.SourceFile): string | undefined {
  if (!source.text.includes("createRequire")) return undefined;
  const statementLike = (pattern: RegExp) => source.statements.find((node) => pattern.test(node.getText(source)));
  const [imported, created] = [statementLike(IMPORTS_CREATE), statementLike(CREATES)];
  if (!imported || !created) return undefined;

  const names = new Map<string, string>();
  const edits: { readonly node: ts.Node; readonly text: string }[] = [];
  let hasOtherUse = false;
  const visit = (node: ts.Node): void => {
    if (node === imported || node === created) return;
    if (ts.isIdentifier(node) && /^(?:createR|r)equire$/.test(node.text)) {
      const specifier = requiredJson(node.parent);
      if (specifier === undefined || (node.parent as ts.CallExpression).expression !== node) hasOtherUse = true;
      else {
        if (!names.has(specifier)) names.set(specifier, `__required_json_${names.size}`);
        edits.push({ node: node.parent, text: names.get(specifier)! });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (hasOtherUse) return undefined;

  const imports = [...names].map(([specifier, name]) => `import ${name} from ${JSON.stringify(specifier)};`).join(" ");
  edits.unshift({ node: imported, text: imports }, { node: created, text: "" });
  return edits
    .sort((left, right) => right.node.end - left.node.end)
    .reduce(
      (text, { node, text: by }) => text.slice(0, node.getStart(source)) + by + text.slice(node.end),
      source.text,
    );
}
