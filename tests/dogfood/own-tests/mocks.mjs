// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Modules with some of their imports replaced. A compiled program has each module once and no loader, so a test's call
// for a module with mocks gets a function of its own, written here before the program is built: each call of it makes
// new instances of the modules that a mock reaches. All other modules are those that the test has too.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import ts from "typescript";

const NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;
const PACKAGE = /[\\/]node_modules[\\/]/;
/** esbuild takes it for a file in the folder of the test. */
const ENTRY = "own-tests-entry.ts";
const SETTINGS = { bundle: true, write: false, format: "esm", platform: "node", target: "esnext", logLevel: "silent" };

const builtinName = (name) => (name.startsWith("node:") ? name : `node:${name}`);

/**
 * What the modules from `specifiers` on import, as esbuild finds it: keys are files, or the names of Node's modules.
 * `commonJs`: the files that are no ES modules. `keyOf`: the module that a specifier names for `import` or `require`.
 */
async function moduleGraph(root, directory, specifiers) {
  const lines = specifiers.map(JSON.stringify).map((name) => `import(${name}); try { require(${name}); } catch {}`);
  const { metafile } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    stdin: { contents: lines.join("\n"), loader: "ts", sourcefile: ENTRY, resolveDir: directory },
    external: [join(root, ".own-tests/*")],
    metafile: true,
  });
  const keyOf = ({ path, external }) => (external && isBuiltin(path) ? builtinName(path) : resolve(root, path));
  const graph = new Map();
  const commonJs = new Set();
  for (const [file, { imports, format }] of Object.entries(metafile.inputs)) {
    graph.set(resolve(root, file), imports.map(keyOf));
    if (format === "cjs") commonJs.add(resolve(root, file));
  }
  const entry = Object.entries(metafile.inputs).find(([file]) => resolve(root, file) === join(directory, ENTRY));
  const named = (specifier, kind) => {
    const found = entry[1].imports.find((part) => part.kind === kind && (part.original ?? part.path) === specifier);
    return found && !(found.external && !isBuiltin(found.path)) ? keyOf(found) : undefined;
  };
  return { graph, commonJs, keyOf: named };
}

/** The modules that a new instance has: those that reach a mock and, if `isFresh`, all files of the project. */
function modulesToCopy(graph, subject, mocks, isFresh) {
  const copied = new Set(isFresh ? [...graph.keys()].filter((file) => !PACKAGE.test(file)) : []);
  for (let size = -1; size !== copied.size; ) {
    size = copied.size;
    for (const [file, imports] of graph) if (imports.some((key) => mocks.has(key) || copied.has(key))) copied.add(file);
  }
  copied.add(subject);
  for (const mock of mocks.keys()) if (!PACKAGE.test(mock) && !isBuiltin(mock)) copied.add(mock);
  return copied;
}

async function exportNames(root, key) {
  if (isBuiltin(key)) return Object.keys(await import(key));
  const { metafile } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    entryPoints: [key],
    packages: "external",
    outdir: join(root, ".own-tests/names"),
    metafile: true,
  });
  return Object.values(metafile.outputs)[0].exports;
}

/** The real module, with the exports that the mock has in the place of its own. */
async function mockSource(root, key, mock, isCommonJs) {
  const real = JSON.stringify(`real:${key}`);
  const given = `const mock = __mocks[${JSON.stringify(mock)}] ?? {};`;
  if (isCommonJs)
    return `const real = require(${real});\n${given}\nmodule.exports = Object.keys(mock).length > 0 ? { ...real, ...mock } : real;`;
  const names = (await exportNames(root, key)).filter((name) => NAME.test(name));
  const valueOf = (name) => `${JSON.stringify(name)} in mock ? mock.${name} : real.${name}`;
  const lines = names.map((name) =>
    name === "default" ? `export default ${valueOf(name)};` : `export const ${name} = ${valueOf(name)};`,
  );
  return `import * as real from ${real};\n${given}\n${lines.join("\n")}`;
}

function awaits(node) {
  if (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)) return true;
  return !ts.isFunctionLike(node) && ts.forEachChild(node, awaits) === true;
}

/**
 * Turns a module into one that exports `instance`, whose calls run what the module runs and answer its exports,
 * for CommonJS the value of `module.exports`.
 */
function asFunction(source, moreImports, isCommonJs) {
  const file = ts.createSourceFile("instance.js", source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  const [imports, body, exports] = [[], [], []];
  for (const statement of file.statements) {
    const text = source.slice(statement.pos, statement.end);
    if (ts.isImportDeclaration(statement)) imports.push(text);
    else if (!ts.isExportDeclaration(statement)) body.push(text);
    else
      for (const { name, propertyName } of statement.exportClause.elements) exports.push([name, propertyName ?? name]);
  }
  const members = exports.map(([name, local]) => `${JSON.stringify(name.text)}: ${local.text}`).join(", ");
  const answer = isCommonJs ? exports[0][1].text : `{ ${members} }`;
  const kind = ts.forEachChild(file, awaits) ? "async function" : "function";
  return `${moreImports.join("")}${imports.join("")}\nexport ${kind} instance(__mocks) {${body.join("")}\nreturn ${answer};\n}\n`;
}

/**
 * The source of a module whose function `instance(mocks)` loads `subject` with `mocks` in the place of the modules
 * `mocked`, all as a file in `directory` names them. Each of `mocked` has the name of a module and the key of its mock.
 * `kind`: how the subject is named, `"dynamic-import"` or `"require-call"`.
 */
export async function instanceSource(root, { directory, output, subject, kind, mocked, isFresh }) {
  const names = [subject, ...mocked.map(({ name }) => name)];
  const { graph, commonJs, keyOf } = await moduleGraph(root, directory, names);
  const subjectKey = keyOf(subject, kind);
  // A package can have one file for `import` and another for `require`: the mock stands for both.
  const mocks = new Map(
    mocked.flatMap(({ name, key }) => ["dynamic-import", "require-call"].map((by) => [keyOf(name, by), key])),
  );
  mocks.delete(undefined);
  const copied = modulesToCopy(graph, subjectKey, mocks, isFresh);
  const pathOf = (key) => (isBuiltin(key) ? key : relative(dirname(output), key).replaceAll("\\", "/"));
  const external = (key) => ({ external: true, path: pathOf(key) });
  // `require` of a module that is not copied: the module imports it, and hands it on.
  const required = [];
  const place = (key, isRequired) => {
    if (mocks.has(key)) return { path: key, namespace: "mock" };
    return placeReal(key, isRequired);
  };
  const placeReal = (key, isRequired) => {
    if (copied.has(key)) return { path: key };
    return isRequired ? { path: key, namespace: "required" } : external(key);
  };
  const plugin = {
    name: "mocks",
    setup(builder) {
      builder.onResolve({ filter: /^real:/ }, ({ path, kind }) =>
        placeReal(path.slice("real:".length), kind === "require-call"),
      );
      builder.onResolve({ filter: /./ }, async ({ path, importer, resolveDir, kind, pluginData }) => {
        if (pluginData === "resolved") return undefined;
        if (isBuiltin(path)) return place(builtinName(path), kind === "require-call");
        const found = await builder.resolve(path, { importer, resolveDir, kind, pluginData: "resolved" });
        return found.errors.length > 0 ? found : place(found.path, kind === "require-call");
      });
      builder.onLoad({ filter: /./, namespace: "mock" }, async ({ path }) => ({
        contents: await mockSource(root, path, mocks.get(path), commonJs.has(path)),
        loader: "js",
        resolveDir: root,
      }));
      builder.onLoad({ filter: /./, namespace: "required" }, ({ path }) => {
        if (!required.includes(path)) required.push(path);
        const value = `__required${required.indexOf(path)}`;
        const isValue = isBuiltin(path) || commonJs.has(path);
        return {
          contents: `module.exports = ${isValue ? `${value}["module.exports"] ?? ${value}.default ?? ${value}` : value};`,
        };
      });
      builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, ({ path }) => ({
        contents: readFileSync(path, "utf8").replaceAll("import.meta.url", JSON.stringify(pathToFileURL(path).href)),
        loader: /\.[cm]?ts$/.test(path) ? "ts" : "js",
      }));
    },
  };
  const isCommonJs = commonJs.has(subjectKey);
  const { outputFiles } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    stdin: {
      contents: `export ${isCommonJs ? "{ default }" : "*"} from ${JSON.stringify(subjectKey)};`,
      loader: "ts",
      resolveDir: directory,
      sourcefile: ENTRY,
    },
    plugins: [plugin],
  });
  const imports = required.map((key, index) => `import * as __required${index} from ${JSON.stringify(pathOf(key))};\n`);
  return asFunction(outputFiles[0].text, imports, isCommonJs);
}

/** The module that `() => import("name")` names, or the name itself where a framework takes that. */
function importedName(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  const call = ts.isArrowFunction(node) ? node.body : node;
  return ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword
    ? call.arguments[0]?.text
    : undefined;
}

/** The names of an object that a test file writes: those of its literal, and those that it gets later. */
function propertyNames(node, file) {
  if (ts.isObjectLiteralExpression(node)) return node.properties.map(({ name }) => name?.text);
  if (!ts.isIdentifier(node)) return [undefined];
  const names = [];
  const visit = (part) => {
    ts.forEachChild(part, visit);
    if (ts.isVariableDeclaration(part) && part.name.text === node.text && part.initializer)
      names.push(
        ...(ts.isObjectLiteralExpression(part.initializer) ? propertyNames(part.initializer, file) : [undefined]),
      );
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left } = part;
      if (ts.isPropertyAccessExpression(left) && left.expression.text === node.text) names.push(left.name.text);
    }
  };
  visit(file);
  return names;
}

/** The modules that the second argument of a mocking call replaces, or `undefined` where the file does not say. */
function mockedModules(node, file) {
  const mocked = ts.isArrayLiteralExpression(node)
    ? node.elements.map((pair, key) => ({
        key,
        name: ts.isArrayLiteralExpression(pair) ? importedName(pair.elements[0]) : undefined,
      }))
    : propertyNames(node, file).map((name) => ({ key: name, name }));
  return mocked.some(({ name }) => name === undefined) ? undefined : mocked;
}

/** The calls of a test file that need an instance of their own: which part of the text each one replaces, and by what. */
function findCalls(source, path) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);
  const resetsModules = source.includes("vi.resetModules()");
  const calls = [];
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node)) return;
    const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
    const isOfTap = callee.text === "mock" && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]);
    if ((callee.text === "mockImport" || isOfTap) && node.arguments.length >= 2) {
      const [subject, mocks] = node.arguments;
      const isByName = ts.isStringLiteralLike(subject);
      const call = {
        at: subject,
        subject: importedName(subject),
        mocked: mockedModules(mocks, file),
        isFresh: isByName,
      };
      // Without mocks, `() => import("name")` stays the import that it is.
      if (call.subject && call.mocked && (isByName || call.mocked.length > 0))
        calls.push({ ...call, replacement: (instance) => instance });
    } else if (resetsModules && node.expression.kind === ts.SyntaxKind.ImportKeyword && importedName(node)) {
      const replacement = (instance) => `vi.importAfterReset(() => ${node.getText()}, ${instance})`;
      calls.push({ at: node, subject: importedName(node), mocked: [], isFresh: true, replacement });
    }
  };
  visit(file);
  return calls.sort((a, b) => a.at.getStart() - b.at.getStart());
}

/** Writes the instances that a test file needs beside the frameworks, and lets the file use them. */
export async function addMockedModules(root, file) {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  if (!/\bmockImport\b|\bt\.mock\(|\bvi\.resetModules\(\)/.test(source)) return;
  const calls = findCalls(source, path);
  if (calls.length === 0) return;
  const directory = join(root, ".own-tests/instances");
  mkdirSync(directory, { recursive: true });
  const isModule = ts.isExternalModule(ts.createSourceFile(path, source, ts.ScriptTarget.ESNext));
  let [text, imports, end] = ["", "", 0];
  for (const [index, { at, subject, mocked, isFresh, replacement }] of calls.entries()) {
    const kind = isModule ? "dynamic-import" : "require-call";
    const output = join(directory, `${file.replaceAll("/", "__")}-${index}.js`);
    writeFileSync(
      output,
      await instanceSource(root, { directory: dirname(path), output, subject, kind, mocked, isFresh }),
    );
    const from = relative(dirname(path), output).replaceAll("\\", "/");
    const name = JSON.stringify(from.startsWith("..") ? from : `./${from}`);
    imports += isModule ? `import * as __mocked${index} from ${name};` : `const __mocked${index} = require(${name});`;
    text += source.slice(end, at.getStart()) + replacement(`__mocked${index}`);
    end = at.getEnd();
  }
  writeFileSync(path, imports + text + source.slice(end));
}
