// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// `import()` with a name that the test makes while it runs. A compiled program holds the modules that its text names, and
// this text names none. So Node, which runs the tests first, writes down the names, and the compiled program finds a
// module for each. A name with a query, `./index.js?1`, is for Node a new instance of the module, also here.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { importedName, instanceSource, withEdits } from "./mocks.mjs";

const FOLDER = ".own-tests/computed";
const loaderOf = (root, file) => join(root, FOLDER, `${file.replaceAll("/", "__")}.js`);
const namesOf = (loader) => `${loader}.names`;
const isRelative = (name) => /^\.{0,2}\//.test(name);

const inNode = (root, file, loader) => `import { appendFileSync } from "node:fs";
export function load(name) {
  appendFileSync(${JSON.stringify(namesOf(loader))}, JSON.stringify(String(name)) + "\\n");
  return import((${isRelative})(name) ? new URL(name, ${JSON.stringify(pathToFileURL(join(root, file)).href)}).href : name);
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

/** Hands each such `import()` of a file to a module beside the frameworks. Answers whether there is one. */
export function addComputedImports(root, file) {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  const calls = source.includes("import(") ? computedImports(source, path) : [];
  if (calls.length === 0) return false;
  const loader = loaderOf(root, file);
  mkdirSync(dirname(loader), { recursive: true });
  writeFileSync(loader, inNode(root, file, loader));
  rmSync(namesOf(loader), { force: true });
  const from = relative(dirname(path), loader).replaceAll("\\", "/");
  const edits = calls.map((at) => ({ at, text: "loadComputed" }));
  const line = `import { load as loadComputed } from ${JSON.stringify(from.startsWith("../") ? from : `./${from}`)};`;
  writeFileSync(path, line + withEdits(source, edits));
  return true;
}

/** Once Node has run the tests: gives the compiled program a module for each name that `file` asked Node for. */
export async function useNamesOfNode(root, file) {
  const loader = loaderOf(root, file);
  if (!existsSync(namesOf(loader))) return;
  const names = readFileSync(namesOf(loader), "utf8").trimEnd().split("\n").map(JSON.parse);
  const directory = dirname(join(root, file));
  const imports = [];
  const entries = [];
  const bases = new Set(names.filter((name) => name.includes("?")).map((name) => name.split("?")[0]));
  for (const base of bases) {
    const output = `${loader}-${imports.length}.js`;
    const instance = { directory, output, subjects: [base], kind: "dynamic-import", mocked: [], isFresh: false };
    writeFileSync(output, await instanceSource(root, instance));
    imports.push(
      `import * as fresh${imports.length} from ${JSON.stringify(`./${relative(dirname(loader), output)}`)};`,
    );
    const key = JSON.stringify(base);
    entries.push(`[${JSON.stringify(`${base}?`)}]: () => fresh${imports.length - 1}.instance({})[${key}]()`);
  }
  for (const name of new Set(names.filter((each) => !each.includes("?")))) {
    const target = isRelative(name) ? relative(dirname(loader), join(directory, name)).replaceAll("\\", "/") : name;
    entries.push(`[${JSON.stringify(name)}]: () => import(${JSON.stringify(target)})`);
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
