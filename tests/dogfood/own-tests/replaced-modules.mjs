// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// `vi.mock(name, factory)` and `jest.mock(name, factory)`: all that a test file loads gets what the factory makes in the
// place of the module. Both frameworks give each test file modules of its own, and replace before they import. So a test
// file that reaches such a call is written here as one module with its own copies of all that reaches a replaced module.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";

import { build } from "esbuild";
import ts from "typescript";

import {
  NAME,
  SETTINGS,
  addMockedModules,
  builtinName,
  exportNames,
  importedName,
  instancePlugin,
  moduleGraph,
  modulesToCopy,
  pathFrom,
  withEdits,
} from "./mocks.mjs";

const parse = (source, path) => ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);

/** The name of the function of `vi` or `jest` that the node calls. */
function calledOf(node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  return ["vi", "vitest", "jest"].includes(node.expression.expression.text) ? node.expression.name.text : undefined;
}

/** The calls at the top of a file that replace a module. */
function replacements(file) {
  const calls = file.statements.filter(ts.isExpressionStatement).map(({ expression }) => expression);
  return calls
    .filter((call) => calledOf(call) === "mock")
    .map((at) => {
      const [name, factory] = [importedName(at.arguments[0]), at.arguments[1]];
      if (!name || !factory) throw new Error(`no module or no factory: ${at.getText()}`);
      return { at, name, factory };
    });
}

/** The names that an import declares, as the pattern of a variable. */
function importPattern({ importClause }) {
  const { name, namedBindings } = importClause;
  if (namedBindings && ts.isNamespaceImport(namedBindings))
    return { pattern: namedBindings.name.text, more: name && `{ default: ${name.text} } = ${namedBindings.name.text}` };
  const named = (namedBindings?.elements ?? []).filter(({ isTypeOnly }) => !isTypeOnly);
  const parts = named.map((part) => `${(part.propertyName ?? part.name).getText()}: ${part.name.text}`);
  return { pattern: `{ ${[...(name ? [`default: ${name.text}`] : []), ...parts].join(", ")} }` };
}

function importAfter(statement) {
  const load = `await import(${statement.moduleSpecifier.getText()})`;
  if (!statement.importClause) return `${load};`;
  const { pattern, more } = importPattern(statement);
  return `const ${[`${pattern} = ${load}`, more].filter(Boolean).join(", ")};`;
}

const containsHoisted = (node) =>
  calledOf(node) === "hoisted" || (!ts.isFunctionLike(node) && ts.forEachChild(node, containsHoisted)) || false;

/**
 * The file in the order in which its framework runs it: what it hoists, its replacements, its imports, the rest.
 * `keyOf` answers the module that a name stands for, and `isShared` whether that is the one of the whole program.
 */
async function inOrder(source, path, { keyOf, isShared, isAwaited }) {
  const file = parse(source, path);
  const edits = [];
  const visit = (node) => {
    ts.forEachChild(node, visit);
    const called = calledOf(node);
    if (called !== "importActual" && called !== "requireActual") return;
    const load = called === "importActual" ? "import" : "require";
    edits.push({ at: node, text: `${load}(${JSON.stringify(`actual:${importedName(node.arguments[0])}`)})` });
  };
  visit(file);
  const textOf = (node) => withEdits(source, edits, node.getStart(), node.getEnd());

  const replaced = new Map(replacements(file).map((call) => [call.at, call]));
  const [shared, first, imports, rest] = [[], [], [], []];
  for (const statement of file.statements) {
    const call = replaced.get(statement.expression);
    if (call) {
      const actual = `() => import(${JSON.stringify(`actual:${call.name}`)})`;
      const made = `${isAwaited ? "await " : ""}(${textOf(call.factory)})(${isAwaited ? actual : ""})`;
      first.push(`__replaced[${JSON.stringify(await keyOf(call.name))}] = ${made};`);
    } else if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) {
      if (await isShared(statement.moduleSpecifier.text)) shared.push(textOf(statement));
      else imports.push(importAfter(statement));
    } else (containsHoisted(statement) ? first : rest).push(textOf(statement));
  }
  return [...shared, ...first, ...imports, ...rest].join("\n");
}

/** What stands in the place of a replaced module. */
async function replacementSource(root, key, isCommonJs) {
  const mock = `__replaced[${JSON.stringify(key)}]`;
  if (isCommonJs) return `module.exports = ${mock};`;
  const names = (await exportNames(root, key)).filter((name) => NAME.test(name) && name !== "default");
  // The default export of a module of Node is the object that has all others.
  const all = isBuiltin(key) ? `${mock}.default ?? ${mock}` : `${mock}.default`;
  return [`export default ${all};`, ...names.map((name) => `export const ${name} = ${mock}.${name};`)].join("\n");
}

/** Lets a file with replacements run in its order, and `actual:name` be the module itself. */
function orderPlugin(files, { mocks, copied }, isAwaited) {
  return {
    name: "replaced modules",
    setup(builder) {
      const keyFrom = (resolveDir, kind) => async (name) => {
        if (isBuiltin(name)) return builtinName(name);
        const found = await builder.resolve(name, { resolveDir, kind, pluginData: "resolved" });
        if (found.errors.length > 0) throw new Error(found.errors[0].text);
        return found.path;
      };
      builder.onResolve({ filter: /^actual:/ }, async ({ path, resolveDir, kind }) => {
        const key = await keyFrom(resolveDir, kind)(path.slice("actual:".length));
        return builder.resolve(`real:${key}`, { resolveDir, kind });
      });
      builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, async ({ path }) => {
        if (!files.has(path)) return undefined;
        const keyOf = keyFrom(dirname(path), "import-statement");
        const isShared = async (name) => {
          const key = await keyOf(name);
          return !mocks.has(key) && !copied.has(key);
        };
        const contents = await inOrder(readFileSync(path, "utf8"), path, { keyOf, isShared, isAwaited });
        return { contents, loader: /\.[cm]?ts$/.test(path) ? "ts" : "js", resolveDir: dirname(path) };
      });
    },
  };
}

/** The files of the project that a test file reaches and that replace modules, with the names of those. */
async function findReplacements(root, path) {
  const { graph } = await moduleGraph(root, dirname(path), [path], { packages: "external" });
  const files = new Map();
  for (const file of graph.keys()) {
    if (!existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    if (!/\b(?:vi|vitest|jest)\s*\.mock\(/.test(source)) continue;
    const names = replacements(parse(source, file)).map(({ name }) => name);
    if (names.length > 0) files.set(file, names);
  }
  return files;
}

/** All modules that a test file and its replacements reach, and the keys of those that are replaced. */
async function wholeGraph(root, path, files) {
  const { graph, commonJs } = await moduleGraph(root, dirname(path), [path]);
  const mocks = new Map();
  for (const [file, names] of files) {
    const found = await moduleGraph(root, dirname(file), names);
    for (const key of found.commonJs) commonJs.add(key);
    for (const [key, imports] of found.graph) graph.set(key, imports);
    for (const name of names)
      for (const kind of ["dynamic-import", "require-call"]) mocks.set(found.keyOf(name, kind), name);
  }
  mocks.delete(undefined);
  return { graph, commonJs, mocks };
}

/** Writes a test file anew where it reaches a call that replaces a module. Answers whether it did. */
async function replaceModules(root, file, framework) {
  const path = join(root, file);
  const files = await findReplacements(root, path);
  if (files.size === 0) return false;
  const { graph, commonJs, mocks } = await wholeGraph(root, path, files);
  const copied = modulesToCopy(graph, [path, ...files.keys()], mocks, false);
  const pathOf = pathFrom(path);
  const required = [];
  const sourceOf = (key) => replacementSource(root, key, commonJs.has(key));
  const { outputFiles } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    entryPoints: [path],
    banner: { js: "const __replaced = {};" },
    plugins: [
      orderPlugin(files, { mocks, copied }, framework === "vitest"),
      instancePlugin({ mocks, copied, commonJs, required, pathOf, sourceOf }),
    ],
  });
  const imports = required.map((key, index) => `import * as __required${index} from ${JSON.stringify(pathOf(key))};\n`);
  writeFileSync(path, imports.join("") + outputFiles[0].text);
  return true;
}

/** Gives a test file the instances of modules that its framework makes for it. */
export async function addOwnModules(root, file, framework) {
  const replaces = framework === "jest" || framework === "vitest";
  if (!(replaces && (await replaceModules(root, file, framework)))) await addMockedModules(root, file);
}
