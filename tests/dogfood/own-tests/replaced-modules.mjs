// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// `vi.mock(name, factory)` and `jest.mock(name, factory)`: all that a test file loads gets what the factory makes in the
// place of the module. Both frameworks give each test file modules of its own, and hoist these calls and `vi.hoisted`
// above the imports. So such a test file is written here as one module with its own copies of all that reaches a replaced
// module. What is hoisted becomes a module that the file imports first.
import { readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";

import ts from "typescript";

import {
  addMockedModules,
  buildCopies,
  builtinName,
  exportNames,
  importedName,
  mocksOf,
  moduleGraph,
  modulesToCopy,
  pathFrom,
  readModule,
  withEdits,
} from "./mocks.mjs";

const HOISTS = /\b(?:vi|vitest|jest)\s*\.(?:mock|hoisted)\b/;
const HOISTED = "hoisted:";
const ACTUAL = "actual:";
const EXPORTS = "exports:";
const parse = (source, path) => ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);
const aliasOf = (name) => `__hoisted_${name}`;

/** The name of the function of `vi` or `jest` that the node calls. */
function calledOf(node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  return ["vi", "vitest", "jest"].includes(node.expression.expression.text) ? node.expression.name.text : undefined;
}

/** Whether evaluating the node calls `vi.hoisted`. */
const callsHoisted = (node) =>
  calledOf(node) === "hoisted" || (!ts.isFunctionLike(node) && ts.forEachChild(node, callsHoisted)) || false;

/** What a test file hoists: the calls that replace a module, and the statements with `vi.hoisted`. */
function hoistedIn(file) {
  const replaced = new Map();
  for (const statement of file.statements) {
    const call = ts.isExpressionStatement(statement) ? statement.expression : undefined;
    if (!call || calledOf(call) !== "mock") continue;
    const [name, factory] = [importedName(call.arguments[0]), call.arguments[1]];
    if (!name || !factory) throw new Error(`no module or no factory: ${call.getText()}`);
    replaced.set(statement, { name, factory });
  }
  const statements = file.statements.filter((statement) => replaced.has(statement) || callsHoisted(statement));
  return { replaced, statements };
}

function namesIn(binding) {
  if (ts.isIdentifier(binding)) return [binding.text];
  return binding.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : namesIn(element.name)));
}

/** The names of values that a statement at the top of a file declares. */
function declaredNames(statement) {
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap(({ name }) => namesIn(name));
  if (ts.isImportDeclaration(statement)) {
    const { name, namedBindings, isTypeOnly } = statement.importClause ?? {};
    if (isTypeOnly) return [];
    const named = namedBindings && (ts.isNamespaceImport(namedBindings) ? [namedBindings] : namedBindings.elements);
    return [...(name ? [name.text] : []), ...(named ?? []).filter((part) => !part.isTypeOnly).map((p) => p.name.text)];
  }
  const isValue = [ts.isFunctionDeclaration, ts.isClassDeclaration, ts.isEnumDeclaration].some((is) => is(statement));
  return isValue && statement.name ? [statement.name.text] : [];
}

function identifiersIn(nodes) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  nodes.forEach(visit);
  return names;
}

/** Lets `importActual` and `requireActual` name the module itself. */
function actualEdits(file) {
  const edits = [];
  const visit = (node) => {
    ts.forEachChild(node, visit);
    const load = { importActual: "import", requireActual: "require" }[calledOf(node)];
    if (load) edits.push({ at: node, text: `${load}(${JSON.stringify(ACTUAL + importedName(node.arguments[0]))})` });
  };
  visit(file);
  return edits;
}

const isAsync = (factory) =>
  factory.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ||
  (factory.body && ts.isCallExpression(factory.body) && factory.body.expression.kind === ts.SyntaxKind.ImportKeyword);

/**
 * A test file in two parts: `hoisted` runs first, `rest` is the file without it. Each imports what it uses of the other.
 * `keyOf` answers the key of the module that a name stands for. What an async factory loads finds all other replacements.
 */
async function splitFile(source, path, keyOf) {
  const file = parse(source, path);
  if (/\.resetModules\(/.test(source)) throw new Error("the file resets modules too");
  const { replaced, statements } = hoistedIn(file);
  const edits = actualEdits(file);
  const textOf = (node) => withEdits(source, edits, node.getStart(), node.getEnd());
  const codeLines = statements.filter((statement) => !replaced.has(statement)).map(textOf);
  const [lines, asyncLines] = [[], []];
  for (const { name, factory } of replaced.values()) {
    const actual = `() => import(${JSON.stringify(ACTUAL + name)})`;
    const make = `() => (${textOf(factory)})(__replaced.isVitest ? ${actual} : undefined)`;
    const args = `(${JSON.stringify(await keyOf(name))}, ${make});`;
    if (isAsync(factory)) asyncLines.push(`await __replaced.setAsync${args}`);
    else lines.push(`__replaced.set${args}`);
  }
  const used = identifiersIn(statements);
  const others = file.statements.filter((statement) => !statements.includes(statement));
  const given = others.flatMap(declaredNames).filter((name) => used.has(name));
  const own = statements.flatMap(declaredNames);
  const list = (names, write) => names.map(write).join(", ");
  const from = JSON.stringify(HOISTED + path);
  return {
    hoisted: `import { ${list(given, (name) => `${aliasOf(name)} as ${name}`)} } from ${JSON.stringify(path)};
${[...codeLines, ...lines, ...asyncLines].join("\n")}
export { ${list(own, (name) => name)} };`,
    rest: `import ${from}; import { ${list(own, (name) => name)} } from ${from};
${withEdits(source, [...edits, ...statements.map((at) => ({ at, text: "" }))], 0, source.length)}
export { ${list(given, (name) => `${name} as ${aliasOf(name)}`)} };`,
  };
}

/** What a file imports that replaces `key`. CommonJS gets what the factory made, as it is. */
function replacementSource(key, isRequired) {
  const name = JSON.stringify(key);
  if (isRequired) return `module.exports = __replaced.get(${name});`;
  return `export * from ${JSON.stringify(`${EXPORTS}${key}.cjs`)};\nconst made = __replaced.defaultOf(${name});\nexport { made as default };`;
}

/** Gives a file that hoists its two parts, and makes the modules behind `actual:name` and `exports:key`. */
function hoistingPlugin({ files, mocks, exportNamesOf }) {
  return {
    name: "hoisting",
    setup(builder) {
      const keyOf = async (name, resolveDir, kind) => {
        if (isBuiltin(name)) return builtinName(name);
        const found = await builder.resolve(name, { resolveDir, kind, pluginData: "resolved" });
        if (found.errors.length > 0) throw new Error(found.errors[0].text);
        return found.path;
      };
      const splitAt = (path) =>
        splitFile(readModule(path), path, async (name) =>
          mocks.get(await keyOf(name, dirname(path), "dynamic-import")),
        );
      const loaderOf = (path) => (/\.[cm]?ts$/.test(path) ? "ts" : "js");
      const virtual = (prefix, namespace) =>
        builder.onResolve({ filter: new RegExp(`^${prefix}`) }, ({ path }) => ({
          path: path.slice(prefix.length),
          namespace,
        }));
      virtual(HOISTED, "hoisted");
      virtual(EXPORTS, "exports");
      builder.onResolve({ filter: new RegExp(`^${ACTUAL}`) }, async ({ path, resolveDir, kind }) => {
        const key = await keyOf(path.slice(ACTUAL.length), resolveDir, kind);
        return builder.resolve(`real:${key}`, { resolveDir, kind });
      });
      builder.onLoad({ filter: /./, namespace: "hoisted" }, async ({ path }) => ({
        contents: (await splitAt(path)).hoisted,
        loader: loaderOf(path),
        resolveDir: dirname(path),
      }));
      builder.onLoad({ filter: /./, namespace: "exports" }, async ({ path }) => {
        const key = path.replace(/\.cjs$/, "");
        const names = JSON.stringify(await exportNamesOf(key));
        return { contents: `module.exports = __replaced.exportsOf(${JSON.stringify(key)}, ${names});` };
      });
      builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, async ({ path }) =>
        files.has(path) ? { contents: (await splitAt(path)).rest, loader: loaderOf(path) } : undefined,
      );
    },
  };
}

/** The files of the project that a test file reaches and that hoist something, with the modules that they replace. */
async function findHoists(root, path) {
  const { graph } = await moduleGraph(root, dirname(path), [path], { packages: "external" });
  const files = new Map();
  let hoistsCode = false;
  for (const file of graph.keys()) {
    const source = /\.[cm]?[jt]s$/.test(file) ? readFileSync(file, "utf8") : "";
    if (!HOISTS.test(source)) continue;
    const { replaced, statements } = hoistedIn(parse(source, file));
    if (statements.length === 0) continue;
    files.set(
      file,
      [...replaced.values()].map(({ name }) => name),
    );
    hoistsCode ||= statements.length > replaced.size;
  }
  return { files, hoistsCode };
}

/** Writes a test file anew where it reaches one that hoists. Answers whether it did. */
async function replaceModules(root, file, framework) {
  const path = join(root, file);
  const { files, hoistsCode } = await findHoists(root, path);
  if (files.size === 0) return false;
  const { graph, commonJs } = await moduleGraph(root, dirname(path), [path]);
  const mocks = new Map();
  for (const [from, names] of files) {
    const found = await moduleGraph(root, dirname(from), names);
    for (const key of found.commonJs) commonJs.add(key);
    for (const [key, imports] of found.graph) graph.set(key, imports);
    const mocked = names.map((name) => ({
      name,
      key: found.keyOf(name, "dynamic-import") ?? found.keyOf(name, "require-call"),
    }));
    for (const [file, key] of mocksOf(found.keyOf, mocked)) mocks.set(file, key);
  }
  // Hoisted code runs before the imports, so nothing of the project may have run. Vitest leaves packages as they are.
  const copied = modulesToCopy(graph, [path, ...files.keys()], mocks, {
    isFresh: hoistsCode,
    inPackages: framework === "jest",
  });
  const exportNamesOf = (key) => (framework === "vitest" ? exportNames(root, key) : []);
  const source = await buildCopies(root, {
    entry: { entryPoints: [path] },
    plugins: [hoistingPlugin({ files, mocks, exportNamesOf })],
    mocks,
    copied,
    commonJs,
    pathOf: pathFrom(path),
    sourceOf: (key, isRequired) => replacementSource(mocks.get(key), isRequired),
  });
  const replacements = pathFrom(path)(join(root, ".own-tests/replacements.js"));
  writeFileSync(
    path,
    `import { Replacements } from ${JSON.stringify(replacements)};
const __replaced = new Replacements(${JSON.stringify(framework)});
${source}`,
  );
  return true;
}

/** Gives a test file the instances of modules that its framework makes for it. */
export async function addOwnModules(root, file, framework) {
  const replaces = framework === "jest" || framework === "vitest";
  if (!(replaces && (await replaceModules(root, file, framework)))) await addMockedModules(root, file);
}
