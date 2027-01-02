// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// `import()` with a name that the test makes while it runs. A compiled program holds the modules that its text names, and
// this text names none. So Node, which runs the tests first, writes down the names, and the compiled program finds a
// module for each. A name with a query, `./index.js?1`, is for Node a new instance of the module, also here.
//
// Not as in Node: an instance has its own copy of the module alone, and a CommonJS module has one per query too.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { importedName, instanceSource, loadLine, specifierFrom, withEdits, withFirstLine } from "./mocks.mjs";

const FOLDER = ".own-tests/computed";
/** Beside the test file, as names mean there what they mean in it. */
const loaderOf = (root, file) => join(root, dirname(file), `own-tests-computed-${basename(file)}.mjs`);
const namesOf = (root, file) => join(root, FOLDER, `${file.replaceAll("/", "__")}.names`);

/** Writes down what Node could import: any other name is an error in the compiled program too. */
const inNode = (names) => `import { appendFileSync } from "node:fs";
export async function load(name, options) {
  name = String(name);
  const loaded = await import(name, options);
  appendFileSync(${JSON.stringify(names)}, JSON.stringify(name) + "\\n");
  return loaded;
}
`;

function computedImports(source, path) {
  const calls = [];
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !importedName(node))
      calls.push(node.expression);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true));
  return calls;
}

/** Hands each such `import()` of a file to a module beside it. Answers whether there is one. */
export function addComputedImports(root, file) {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  const calls = /\bimport\s*\(/.test(source) ? computedImports(source, path) : [];
  if (calls.length === 0) return false;
  const [loader, names] = [loaderOf(root, file), namesOf(root, file)];
  mkdirSync(dirname(names), { recursive: true });
  writeFileSync(names, "");
  writeFileSync(loader, inNode(names));
  const edits = calls.map((at) => ({ at, text: "__computed.load" }));
  writeFileSync(path, withFirstLine(withEdits(source, edits), loadLine(source, path, "__computed", loader)));
  return true;
}

/** Once Node has run the tests: gives the compiled program a module for each name that `file` asked Node for. */
export async function useNamesOfNode(root, file) {
  const loader = loaderOf(root, file);
  const lines = readFileSync(namesOf(root, file), "utf8").split("\n").filter(Boolean);
  const names = [...new Set(lines.map(JSON.parse))];
  const pathOf = (name) => (name.startsWith("file:") ? fileURLToPath(name) : name);
  const imports = [];
  const entries = names
    .filter((name) => !name.includes("?"))
    .map((name) => `[${JSON.stringify(name)}]: () => import(${JSON.stringify(pathOf(name))})`);
  const bases = new Set(names.filter((name) => name.includes("?")).map((name) => name.split("?")[0]));
  for (const [index, base] of [...bases].entries()) {
    const output = join(root, FOLDER, `${file.replaceAll("/", "__")}-${index}.js`);
    const instance = { output, subjects: [pathOf(base)], kind: "dynamic-import", mocked: [], isFresh: false };
    writeFileSync(output, await instanceSource(root, { ...instance, directory: dirname(loader) }));
    imports.push(`import * as fresh${index} from ${JSON.stringify(specifierFrom(loader, output))};`);
    const load = `fresh${index}.instance({})[${JSON.stringify(pathOf(base))}]()`;
    entries.push(`[${JSON.stringify(`${base}?`)}]: () => ${load}`);
  }
  writeFileSync(
    loader,
    `${imports.join("\n")}
const modules = { __proto__: null, ${entries.join(", ")} };
const loaded = new Map();
export async function load(name) {
  name = String(name);
  const make = modules[name.includes("?") ? name.slice(0, name.indexOf("?") + 1) : name];
  if (!make) throw new Error("Node did not import " + name);
  if (!loaded.has(name)) loaded.set(name, make());
  return loaded.get(name);
}
`,
  );
}
