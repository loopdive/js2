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

export const NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;
const PACKAGE = /[\\/]node_modules[\\/]/;
/** esbuild takes it for a file in the folder of the test. */
const ENTRY = "own-tests-entry.ts";
const SETTINGS = {
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "esnext",
  logLevel: "silent",
};

const builtinName = (name) => (name.startsWith("node:") ? name : `node:${name}`);
/** How the module `output` names a module. */
export const pathFrom = (output) => (key) =>
  isBuiltin(key)
    ? key
    : relative(dirname(output), key)
        .replaceAll("\\", "/")
        .replace(/^(?!\.\.?\/)/, "./");

/**
 * What the modules from `specifiers` on import, as esbuild finds it: keys are files, or the names of Node's modules.
 * `settings`: more settings of esbuild. `commonJs`: the files that are no ES modules. `keyOf`: the module that a specifier names for `import` or `require`.
 */
export async function moduleGraph(root, directory, specifiers, settings = {}) {
  const lines = specifiers.map(JSON.stringify).map((name) => `import(${name}); try { require(${name}); } catch {}`);
  const { metafile } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    stdin: { contents: lines.join("\n"), loader: "ts", sourcefile: ENTRY, resolveDir: directory },
    external: [join(root, ".own-tests/*")],
    metafile: true,
    ...settings,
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
  graph.delete(join(directory, ENTRY));
  return { graph, commonJs, keyOf: named };
}

/**
 * The modules that a new instance has: the subjects, those that reach a mock or one of these and, if `isFresh`, all
 * files of the project. Without `inPackages` the packages keep what they import.
 */
export function modulesToCopy(graph, subjects, mocks, { isFresh, inPackages = true }) {
  const copied = new Set(isFresh ? [...graph.keys()].filter((file) => !PACKAGE.test(file)) : []);
  for (const subject of subjects) copied.add(subject);
  for (const mock of mocks.keys()) if (!PACKAGE.test(mock) && !isBuiltin(mock)) copied.add(mock);
  for (let size = -1; size !== copied.size; ) {
    size = copied.size;
    for (const [file, imports] of graph) {
      if (!inPackages && PACKAGE.test(file)) continue;
      if (imports.some((key) => mocks.has(key) || copied.has(key))) copied.add(file);
    }
  }
  return copied;
}

/** The files that stand for each of `mocked`: a package can have one for `import` and another for `require`. */
export function mocksOf(keyOf, mocked) {
  const pairs = mocked.flatMap(({ name, key }) =>
    ["dynamic-import", "require-call"].map((by) => [keyOf(name, by), key]),
  );
  return new Map(pairs.filter(([file]) => file !== undefined));
}

export async function exportNames(root, key) {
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

/**
 * What stands for a module. Where the mock `isWhole`, as in tap, it is all there is. Elsewhere the real module keeps the
 * exports that the mock does not have, and only a mock that is no object stands as it is.
 */
async function mockSource(root, key, mock, { isCommonJs, isWhole }) {
  const real = JSON.stringify(`real:${key}`);
  const given = `const isMocked = Object.hasOwn(__mocks, ${JSON.stringify(mock)}), mock = isMocked ? __mocks[${JSON.stringify(mock)}] : {};
const merged = (real) => (!isMocked ? real : ${!isWhole} && Object(mock) === mock && typeof mock !== "function" ? { ...real, ...mock } : mock);`;
  if (isCommonJs) return `const real = require(${real});\n${given}\nmodule.exports = merged(real);`;
  const names = (await exportNames(root, key)).filter((name) => NAME.test(name));
  const valueOf = (name) =>
    `${JSON.stringify(name)} in mock${isWhole ? " || isMocked" : ""} ? mock.${name} : real.${name}`;
  // The default export of a module of Node is the object that has all others.
  const rest = isWhole || isBuiltin(key) ? "merged(real.default)" : "real.default";
  const lines = names.map((name) =>
    name === "default"
      ? `export default "default" in mock ? mock.default : ${rest};`
      : `export const ${name} = ${valueOf(name)};`,
  );
  return `import * as real from ${real};\n${given}\n${lines.join("\n")}`;
}

/** Turns a module into one that exports `instance`: each call runs what the module runs and answers its default export. */
function asFunction(source, mocked) {
  const file = ts.createSourceFile("instance.js", source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  const [imports, body] = [[], []];
  let answer;
  for (const statement of file.statements) {
    const text = source.slice(statement.pos, statement.end);
    if (ts.isImportDeclaration(statement)) imports.push(text);
    else if (ts.isExportDeclaration(statement)) answer = statement.exportClause.elements[0].propertyName.text;
    else body.push(text);
  }
  return `${imports.join("")}
function __checkMocks(mocks) {
  const known = ${JSON.stringify(mocked.map(({ key }) => String(key)))};
  const unknown = Object.keys(mocks).find((key) => !known.includes(key));
  if (unknown !== undefined) throw new Error("the test setup did not see the mock of " + unknown);
}
export function instance(__mocks) {
__checkMocks(__mocks);
${body.join("")}
return ${answer};
}
`;
}

/** The key of the module that a name stands for in a folder. */
export async function resolveKey(builder, name, place) {
  if (isBuiltin(name)) return { key: builtinName(name) };
  const { path, errors } = await builder.resolve(name, { ...place, pluginData: "resolved" });
  return errors.length > 0 ? { errors } : { key: path };
}

export const loaderOf = (path) => (/\.[cm]?ts$/.test(path) ? "ts" : "js");

/** A module as it is in its own place, also when it is written into another one. */
export function readModule(path) {
  const places = { url: pathToFileURL(path).href, dirname: dirname(path), filename: path };
  return readFileSync(path, "utf8").replace(/\bimport\.meta\.(url|dirname|filename)\b/g, (_, name) =>
    JSON.stringify(places[name]),
  );
}

/**
 * Places each module of an instance: its mock, which has the source `sourceOf(key)`, its own copy, or the module that the
 * whole program shares.
 */
function instancePlugin({ mocks, copied, commonJs, required, pathOf, sourceOf }) {
  const placeReal = (key, isRequired) => {
    if (copied.has(key)) return { path: key };
    return isRequired ? { path: key, namespace: "required" } : { external: true, path: pathOf(key) };
  };
  // esbuild takes a file of this name for CommonJS, whatever the real one is.
  const placeMock = (key, isRequired) =>
    isRequired
      ? { path: `${key}.cjs`, namespace: "required-mock", pluginData: key }
      : { path: key, namespace: "mock", pluginData: key };
  const place = (key, isRequired) => (mocks.has(key) ? placeMock(key, isRequired) : placeReal(key, isRequired));
  return {
    name: "mocks",
    setup(builder) {
      builder.onResolve({ filter: /^real:/ }, ({ path, kind }) =>
        placeReal(path.slice("real:".length), kind === "require-call"),
      );
      builder.onResolve({ filter: /./ }, async ({ path, importer, resolveDir, kind, pluginData }) => {
        if (pluginData === "resolved") return undefined;
        const { key, errors } = await resolveKey(builder, path, { importer, resolveDir, kind });
        return key === undefined ? { errors } : place(key, kind === "require-call");
      });
      for (const namespace of ["mock", "required-mock"])
        builder.onLoad({ filter: /./, namespace }, async ({ pluginData: key }) => ({
          contents: await sourceOf(key, namespace === "required-mock"),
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
        contents: readModule(path),
        loader: loaderOf(path),
      }));
    },
  };
}

/** One module with its own copies: `entry` and `plugins` are esbuild's, the rest is as `instancePlugin` takes it. */
export async function buildCopies(root, { entry, plugins = [], pathOf, ...places }) {
  // `require` of a module that is not copied: the module imports it, and hands it on.
  const required = [];
  const { outputFiles } = await build({
    ...SETTINGS,
    absWorkingDir: root,
    ...entry,
    plugins: [...plugins, instancePlugin({ ...places, pathOf, required })],
  });
  const imports = required.map((key, index) => `import * as __required${index} from ${JSON.stringify(pathOf(key))};\n`);
  return imports.join("") + outputFiles[0].text;
}

/**
 * The source of a module whose `instance(mocks)` answers the loaders of `subjects`, by name. What they load is there
 * once, with `mocks` in the place of the modules `mocked`, and each module runs when it is first loaded. Each of
 * `mocked` has the name of a module and the key of its mock. All names are as a file in `directory` writes them.
 * `isWhole`: whether a mock has nothing of the real module. `kind`: how the subjects are named, `"dynamic-import"` or `"require-call"`.
 */
export async function instanceSource(root, { directory, output, subjects, kind, mocked, isFresh, isWhole }) {
  const { graph, commonJs, keyOf } = await moduleGraph(root, directory, [
    ...subjects,
    ...mocked.map(({ name }) => name),
  ]);
  const mocks = mocksOf(keyOf, mocked);
  const subjectKeys = subjects.map((name) => keyOf(name, kind));
  const isRequired = kind === "require-call";
  const load = isRequired ? "require" : "import";
  const loaders = subjects.map(JSON.stringify).map((name) => `${name}: () => ${load}(${name})`);
  const contents = `export default { ${loaders.join(", ")} };`;
  const source = await buildCopies(root, {
    entry: { stdin: { contents, loader: "ts", resolveDir: directory, sourcefile: ENTRY } },
    mocks,
    copied: modulesToCopy(graph, subjectKeys, mocks, { isFresh }),
    commonJs,
    pathOf: pathFrom(output),
    sourceOf: (key) =>
      mockSource(root, key, mocks.get(key), {
        isCommonJs: commonJs.has(key) || (isRequired && isBuiltin(key)),
        isWhole,
      }),
  });
  return asFunction(source, mocked);
}

/** The part of a text from `start` to `end`, with new text in the place of some of its nodes, the outer ones first. */
export function withEdits(source, edits, start = 0, end = source.length) {
  const inside = edits.filter(({ at }) => at.getStart() >= start && at.getEnd() <= end);
  let [text, from] = ["", start];
  for (const { at, text: inserted } of inside.sort((a, b) => a.at.getStart() - b.at.getStart())) {
    if (at.getStart() < from) continue;
    text += source.slice(from, at.getStart()) + inserted;
    from = at.getEnd();
  }
  return text + source.slice(from, end);
}

/** The module that `() => import("name")` names, or the name itself where a framework takes that. */
export function importedName(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  const call = ts.isArrowFunction(node) ? node.body : node;
  const isImport = ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword;
  return isImport && ts.isStringLiteralLike(call.arguments[0]) ? call.arguments[0].text : undefined;
}

/** `node`, or the text that it stands for: a name that the file declares once, as a constant. */
function constantOf(node, file) {
  if (!ts.isIdentifier(node)) return node;
  const declared = [];
  const visit = (part) => {
    ts.forEachChild(part, visit);
    if ((ts.isVariableDeclaration(part) || ts.isParameter(part)) && part.name.text === node.text) declared.push(part);
  };
  visit(file);
  const [{ initializer, parent } = {}] = declared;
  const isText = declared.length === 1 && parent.flags & ts.NodeFlags.Const && ts.isStringLiteralLike(initializer);
  return isText ? initializer : node;
}

/** The names of an object that a test file writes, in its literal or later: one is `undefined` where it does not say. */
function propertyNames(node, file) {
  if (ts.isObjectLiteralExpression(node)) return node.properties.map(({ name }) => name?.text);
  const [values, names] = [[], []];
  const visit = (part) => {
    ts.forEachChild(part, visit);
    if (ts.isVariableDeclaration(part) && part.name.text === node.text && part.initializer)
      values.push(part.initializer);
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left } = part;
      if (ts.isPropertyAccessExpression(left) && left.expression.text === node.text) names.push(left.name.text);
    }
  };
  if (ts.isIdentifier(node)) visit(file);
  if (values.length === 0 || !values.every(ts.isObjectLiteralExpression)) return [undefined];
  return [...names, ...values.flatMap((value) => propertyNames(value, file))];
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

/**
 * The instances that a test file needs, and the parts of its text that use them. A call with mocks has one of its own.
 * After `vi.resetModules()` all imports of the file share one, until the next reset.
 */
function findInstances(source, path) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);
  const instances = [];
  const reset = { subjects: [], kind: "dynamic-import", mocked: [], isFresh: true, edits: [] };
  const visit = (node) => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node)) return;
    const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.text;
    const [subject, mocks] = node.arguments;
    if (name === "resetModules") reset.edits.push({ at: node, textWith: (made) => `vi.resetModules(${made})` });
    else if (node.expression.kind === ts.SyntaxKind.ImportKeyword && importedName(node)) {
      const specifier = importedName(node);
      if (!reset.subjects.includes(specifier)) reset.subjects.push(specifier);
      const textWith = (made) => `vi.importAfterReset(() => ${node.getText()}, ${made}, ${JSON.stringify(specifier)})`;
      reset.edits.push({ at: node, textWith });
    } else if ((name === "mock" || name === "mockImport") && mocks) {
      const module = constantOf(subject, file);
      const specifier = importedName(module);
      const mocked = mockedModules(mocks, file);
      // tap names the module, loads all files of the project anew, and replaces modules as a whole. ubqtest has the import, which needs no instance
      // where nothing is mocked.
      const isFresh = ts.isStringLiteralLike(module);
      if (!specifier || !mocked || !(isFresh || mocked.length > 0)) return;
      const textWith = (made) => `(mocks) => ${made}.instance(mocks)[${JSON.stringify(specifier)}]()`;
      const kind = name === "mock" ? "require-call" : "dynamic-import";
      instances.push({
        subjects: [specifier],
        kind,
        mocked,
        isFresh,
        isWhole: isFresh,
        edits: [{ at: subject, textWith }],
      });
    }
  };
  visit(file);
  if (/\bvi\.resetModules\(\)/.test(source) && reset.subjects.length > 0) instances.push(reset);
  return instances;
}

/** How the file `path` names the file `target`. */
export function specifierFrom(path, target) {
  const from = relative(dirname(path), target).replaceAll("\\", "/");
  return from.startsWith("../") ? from : `./${from}`;
}

/** The line with which the test file `source` gets the module `target` as `name`. */
export function loadLine(source, path, name, target) {
  const isModule = ts.isExternalModule(ts.createSourceFile(path, source, ts.ScriptTarget.ESNext));
  const specifier = JSON.stringify(specifierFrom(path, target));
  return isModule ? `import * as ${name} from ${specifier};` : `const ${name} = require(${specifier});`;
}

/** `source` with `line` before its code, and after the directive that makes the code strict. */
export function withFirstLine(source, line) {
  const directive = /^(?:\s|\/\/.*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*(["'])use strict\1;?/.exec(source)?.[0] ?? "";
  // The line follows at once, where an end of line ended the directive.
  const end = /["']$/.test(directive) ? ";" : "";
  return directive + end + line + source.slice(directive.length);
}

/**
 * Writes the instances that a test file needs beside the frameworks, and lets the file use them. A call for a module
 * that can't be made fails.
 */
export async function addMockedModules(root, file) {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  if (!/\bmock(?:Import)?\b|\bresetModules\b/.test(source)) return;
  const directory = join(root, ".own-tests/instances");
  mkdirSync(directory, { recursive: true });
  let imports = "";
  const edits = [];
  for (const [index, instance] of findInstances(source, path).entries()) {
    const output = join(directory, `${file.replaceAll("/", "__")}-${index}.js`);
    const made = await instanceSource(root, { ...instance, directory: dirname(path), output }).catch(() => undefined);
    if (made === undefined) {
      edits.push(...instance.edits.map(({ at, textWith }) => ({ at, text: textWith("undefined") })));
      continue;
    }
    writeFileSync(output, made);
    imports += loadLine(source, path, `__mocked${index}`, output);
    edits.push(...instance.edits.map(({ at, textWith }) => ({ at, text: textWith(`__mocked${index}`) })));
  }
  writeFileSync(path, withFirstLine(withEdits(source, edits), imports));
}
