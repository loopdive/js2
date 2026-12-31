// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Shared Test262 fixture-graph discovery for the project and test262.fyi
// runners. This module deliberately performs no compilation and imports no
// optional test262.fyi code, so both verdict lanes can use one graph oracle.
import fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { frontmatterList } from "./test262-frontmatter.mjs";
import {
  moduleBesideScript,
  typedModuleEncoding,
  typedModuleName,
  typedModuleSource,
} from "../src/shared/contracts/typed-module.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST262_ROOT = join(ROOT, "test262");
const NAMESPACE_TEST_PREFIX = "language/module-code/namespace/";
// (#9336) A module may also defer itself.
const SELF_NAMESPACE_TEST_PREFIXES = [NAMESPACE_TEST_PREFIX, "language/import/import-defer/"];
const requireParser = createRequire(join(ROOT, "package.json"));
let parser;

function isCanonicalValueSelfEntry(entryFile) {
  return (
    typeof entryFile === "string" &&
    entryFile.startsWith("./language/module-code/") &&
    !entryFile.startsWith(`./${NAMESPACE_TEST_PREFIX}`) &&
    entryFile.endsWith(".js") &&
    !/[\\?#]/.test(entryFile) &&
    !entryFile.includes("_FIXTURE") &&
    entryFile
      .slice(2)
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  );
}

function isValueSelfImport(ts, node, sourceFile, entryFile) {
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  if (node.parent !== sourceFile || !clause || clause.isTypeOnly || node.attributes || node.assertClause) return false;
  if (bindings) {
    if (!ts.isNamedImports(bindings) || bindings.elements.length === 0) return false;
    if (
      bindings.elements.some((element) => element.isTypeOnly || !ts.isIdentifier(element.propertyName ?? element.name))
    ) {
      return false;
    }
  }
  if (!clause.name && !bindings) return false;
  if (!ts.isStringLiteral(node.moduleSpecifier)) return false;
  const specifier = node.moduleSpecifier.text;
  if (!/^\.\.?\//.test(specifier) || !specifier.endsWith(".js") || /[\\?#]/.test(specifier)) return false;
  const entry = resolve(ROOT, "test262", "test", entryFile);
  return resolve(dirname(entry), specifier) === entry;
}

/**
 * Admit only an entry-only ES2015 value-import graph. Every actual static
 * edge must resolve to this entry; syntax we cannot represent declines the
 * route. The parser is loaded only for candidates, never for ordinary tests.
 * Namespace self-imports retain their independent #4759 route below.
 */
export function hasPinnedEntryValueSelfImport(entryFile, source) {
  if (!isCanonicalValueSelfEntry(entryFile) || typeof source !== "string" || !/\bimport\b/.test(source)) return false;
  const ts = (parser ??= requireParser("typescript"));
  const sourceFile = ts.createSourceFile(entryFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (sourceFile.parseDiagnostics.length > 0) return false;
  let importCount = 0;
  let valid = true;
  const visit = (node) => {
    if (!valid) return;
    if (
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportTypeNode(node) ||
      (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier)
    ) {
      valid = false;
      return;
    }
    if (ts.isImportDeclaration(node)) {
      if (!isValueSelfImport(ts, node, sourceFile, entryFile)) {
        valid = false;
        return;
      }
      importCount++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return valid && importCount > 0;
}

function normalizeTestPath(path) {
  const normalized = path
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .replace(/^test\//, "");
  if (!normalized || normalized.split("/").includes("..")) {
    throw new Error(`invalid test262 path: ${path}`);
  }
  return normalized;
}

// Keep quoted module specifiers intact while hiding comments and templates
// from the small import recognizers below. Test262 frontmatter often contains
// import examples which must not become real graph edges.
const maskCommentsAndTemplates = (source) => maskText(source, "'\"");
const maskComments = (source) => maskText(source, "'\"`");

/** `source` with blanks for its comments, and for each template unless "`" is one of the `quotes`. */
function maskText(source, quotes) {
  const masked = source.split("");
  let quote;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    const next = source[index + 1];

    if (quote) {
      if (char === "\\") {
        index++;
        continue;
      }
      if (char === quote) quote = undefined;
      continue;
    }
    if (quotes.includes(char)) {
      quote = char;
      continue;
    }
    if (char === "`" || (char === "/" && (next === "/" || next === "*"))) {
      const lineComment = char === "/" && next === "/";
      const blockComment = char === "/" && next === "*";
      const closing = blockComment ? "*/" : char;
      masked[index] = " ";
      if (blockComment || lineComment) masked[++index] = " ";
      for (index++; index < source.length; index++) {
        const current = source[index];
        if (current !== "\n" && current !== "\r") masked[index] = " ";
        if (lineComment && (current === "\n" || current === "\r")) break;
        if (!lineComment && current === "\\") {
          if (index + 1 < source.length) masked[++index] = " ";
          continue;
        }
        if (!lineComment && source.startsWith(closing, index)) {
          if (closing.length === 2) masked[++index] = " ";
          break;
        }
      }
    }
  }
  return masked.join("");
}

/** Return relative static import/export specifiers ending in `_FIXTURE.js`. */
export function staticFixtureSpecifiers(source) {
  const masked = maskCommentsAndTemplates(source);
  const declaration =
    /(?:^|[;\r\n])\s*(?:import(?:\s+(?!\s*[.(])|(?=[*{]))(?:(?:(?!;).)*?\bfrom\s*)?|export\s+(?:(?!;).)*?\bfrom\s*)(['"])([^'"]*_FIXTURE\.js)\1(?!\s*with\s*\{\s*(?:type|"type"|'type')\s*:\s*(['"])(?:json|text|bytes)\3)/gms;
  const specifiers = [];
  let match;
  while ((match = declaration.exec(masked)) !== null) specifiers.push(match[2]);
  return [...new Set(specifiers)];
}

/** An `import(` up to its specifier, (#9323) in any phase, or (#10175) a ShadowRealm's `importValue(`. */
const IMPORT_CALL = String.raw`(?:\bimport(?:\s*\.\s*(?:defer|source))?|\.\s*importValue)\s*\(\s*`;

/**
 * Return literal dynamic-import fixture specifiers. They are recorded
 * separately, since treating them as eager static edges would silently change
 * module semantics.
 */
export function dynamicFixtureSpecifiers(source) {
  const masked = maskCommentsAndTemplates(source);
  const dynamicImport = new RegExp(`${IMPORT_CALL}(['"])([^'"]*_FIXTURE\\.js)\\1(?:\\s*,[^)]*)?\\)`, "gms");
  return [...new Set([...masked.matchAll(dynamicImport)].map((match) => match[2]))];
}

/**
 * (#9014) The files a source requests as JSON or text. Whether an `import()` does is asked at run time, so one of a file
 * that is no JavaScript may ask for each type the source spells.
 */
export function typedFixtureRequests(source) {
  const masked = maskCommentsAndTemplates(source);
  const requests = [];
  for (const [, , specifier, , type] of masked.matchAll(
    /\b(?:from|import)\s*(['"])(\.\.?\/[^'"]*)\1\s*with\s*\{\s*(?:type|"type"|'type')\s*:\s*(['"])(json|text|bytes)\3/g,
  ))
    requests.push({ specifier, type, dynamic: false });
  const spelled = new Set([...masked.matchAll(/(['"])(json|text|bytes)\1/g)].map((match) => match[2]));
  for (const [, , specifier] of masked.matchAll(/\bimport\s*\(\s*(['"])([^'"]*_FIXTURE(?:\.(?!js\b)\w+)?)\1\s*,/g))
    for (const type of spelled) requests.push({ specifier, type, dynamic: true });
  return requests;
}

/**
 * (#8894) The fixtures a computed specifier (`import(a || b)`) may name: each one the source spells, and (#9203) those
 * of `siblings()`, the names in its directory, whose end it spells (`import(start + "_FIXTURE.js")`). A template
 * without a substitution spells its text too (#9537).
 */
export function computedFixtureSpecifiers(source, siblings = () => []) {
  const masked = maskCommentsAndTemplates(source);
  if (!new RegExp(`${IMPORT_CALL}[^'"\\s]`).test(masked)) return [];
  const spelled = [
    ...[...masked.matchAll(/(['"])([^'"]*_FIXTURE\.js)\1/g)].map((match) => match[2]),
    ...[...maskComments(source).matchAll(/`([^`$\\]*_FIXTURE\.js)`/g)].map((match) => match[1]),
  ];
  const [whole, ends] = [spelled.filter(isRelative), spelled.filter((text) => !isRelative(text))];
  const completed = ends.length === 0 ? [] : siblings().filter((name) => ends.some((end) => name.endsWith(end)));
  return [...new Set([...whole, ...completed.map((name) => `./${name}`)])];
}

const isRelative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");

/** Return relative static module specifiers (imports and export-from edges). */
export function staticRelativeModuleSpecifiers(source) {
  const masked = maskCommentsAndTemplates(source);
  const declaration =
    /(?:^|[;\r\n])\s*(?:import(?:\s+(?!\s*[.(])|(?=[*{]))(?:(?:(?!;).)*?\bfrom\s*)?|export\s+(?:(?!;).)*?\bfrom\s*)(['"])(\.\.?\/[^'"]+)\1/gms;
  const specifiers = [];
  let match;
  while ((match = declaration.exec(masked)) !== null) specifiers.push(match[2]);
  return [...new Set(specifiers)];
}

/**
 * Whether an entry statically imports itself through a relative specifier.
 *
 * Test262's module-namespace tests deliberately use this shape to obtain the
 * current module's namespace object. The ordinary single-source compiler has
 * no module graph to resolve that edge; callers can use this predicate to
 * provide the entry under its pinned virtual path without rewriting the test.
 */
export function hasSelfModuleImport(testPath, entrySource, { test262Root = TEST262_ROOT } = {}) {
  const normalizedEntry = normalizeTestPath(testPath);
  const testRoot = resolve(test262Root, "test");
  const entryAbsolute = resolve(testRoot, normalizedEntry);
  return staticRelativeModuleSpecifiers(entrySource).some((specifier) => {
    const target = resolve(testRoot, dirname(normalizedEntry), specifier);
    return target === entryAbsolute || `${target}.js` === entryAbsolute;
  });
}

/**
 * Validate the only empty static graph that the FYI worker may link: a
 * Test262 module-namespace entry which imports its own canonical virtual key.
 *
 * `compileMulti` needs the entry key even when there are no `_FIXTURE.js`
 * dependencies. Keep this check here so the reader and worker use the same
 * static-edge oracle; a caller-supplied boolean or arbitrary entryFile alone
 * is never enough to activate the graph path.
 */
export function hasPinnedNamespaceSelfModuleImport(entryFile, entrySource, { test262Root = TEST262_ROOT } = {}) {
  if (typeof entryFile !== "string" || typeof entrySource !== "string" || !entryFile.startsWith("./")) return false;
  const testPath = entryFile.slice(2);
  if (!SELF_NAMESPACE_TEST_PREFIXES.some((prefix) => testPath.startsWith(prefix))) return false;
  if (testPath.split("/").some((segment) => segment.length === 0 || segment === "." || segment === "..")) return false;

  try {
    // `discoverFixtureGraph` produces this canonical virtual-key form. Reject
    // dot, parent, empty, and noncanonical paths before resolving the source's
    // relative import.
    if (`./${normalizeTestPath(testPath)}` !== entryFile) return false;
  } catch {
    return false;
  }

  return hasSelfModuleImport(testPath, entrySource, { test262Root });
}

/** (#9203) Whether a Script `import()`s its own file, which is then a module beside it. */
function importsItselfAsModule(entryPath, source) {
  if (/^flags:.*\bmodule\b/m.test(source)) return false;
  const masked = maskCommentsAndTemplates(source);
  return [...masked.matchAll(/\bimport\s*\(\s*(['"])([^'"]*)\1/g)].some(
    (match) => isRelative(match[2]) && posix.join(posix.dirname(entryPath), match[2]) === entryPath,
  );
}

function resolveFixture(testRoot, importerPath, specifier, { required = true, type } = {}) {
  if (!isRelative(specifier)) {
    throw new Error(`fixture specifier must be relative in ${importerPath}: ${specifier}`);
  }
  const absolute = resolve(testRoot, dirname(importerPath), specifier);
  if (absolute !== testRoot && !absolute.startsWith(`${testRoot}${sep}`)) {
    throw new Error(`fixture escapes pinned Test262 test root in ${importerPath}: ${specifier}`);
  }
  const fixturePath = relative(testRoot, absolute).replaceAll("\\", "/");
  if (type === undefined && !fixturePath.endsWith("_FIXTURE.js")) {
    throw new Error(`invalid Test262 fixture path in ${importerPath}: ${specifier}`);
  }
  const exists = fs.existsSync(absolute) && fs.statSync(absolute).isFile();
  if (required && !exists) {
    throw new Error(`missing Test262 fixture imported by ${importerPath}: ${specifier}`);
  }
  return { absolute, fixturePath, exists, type };
}

/** A test file as a module beside the entry, behind the harness files that a host runs as scripts before it. */
function testFileModule(test262Root, text) {
  const harness = ["assert.js", "sta.js", ...(frontmatterList(text, "includes") ?? [])];
  return [...harness.map((name) => fs.readFileSync(join(test262Root, "harness", name), "utf8")), text].join("\n");
}

/**
 * Read the reachable static Test262 fixture graph for one entry and separately
 * inventory the literal dynamic fixture imports, each with the fixtures it
 * imports in turn that the static graph lacks. Static keys stay rooted at the
 * pinned Test262 `test/` tree. Dynamic files are never promoted to static
 * edges; runners can reject an unsupported target without changing execution.
 */
export function discoverFixtureGraph(testPath, entrySource, { test262Root = TEST262_ROOT } = {}) {
  const normalizedEntry = normalizeTestPath(testPath);
  const testRoot = resolve(test262Root, "test");
  const fixtureFiles = {};
  const dynamicFixtureFiles = {};
  const dynamicFixtures = [];
  const visited = new Set();

  // Only the static graph must be complete. Some parse-negative Test262 cases
  // intentionally name a conventional `empty_FIXTURE.js` which is absent
  // because evaluation must never be reached. Preserve the edge for
  // standalone's honest #3494 verdict, but do not let an unevaluated target
  // abort discovery of the whole corpus.
  const read = ({ absolute, fixturePath, exists, type, isTestFile }, files) => {
    const name = type === undefined ? fixturePath : typedModuleName(fixturePath, type);
    if (visited.has(name)) return;
    visited.add(name);
    const source = exists ? fs.readFileSync(absolute, typedModuleEncoding(type)) : null;
    const text = isTestFile ? testFileModule(test262Root, source) : source;
    files[`./${name}`] = exists && type !== undefined ? typedModuleSource(fixturePath, text, type) : text;
    if (exists && type === undefined) visit(fixturePath, text, files);
  };
  // (#9199) A module may import a test file: the entry, which is in the graph, or another one.
  const testFiles = (importerPath, source) =>
    staticRelativeModuleSpecifiers(source)
      .map((specifier) => resolve(testRoot, dirname(importerPath), specifier))
      .filter((absolute) => absolute.endsWith(".js") && !absolute.endsWith("_FIXTURE.js") && fs.existsSync(absolute))
      .map((absolute) => ({
        absolute,
        fixturePath: relative(testRoot, absolute).replaceAll("\\", "/"),
        exists: true,
        isTestFile: true,
      }))
      .filter(({ fixturePath }) => fixturePath !== normalizedEntry);
  const visit = (importerPath, source, files) => {
    for (const testFile of testFiles(importerPath, source)) read(testFile, files);
    const siblings = () => fs.readdirSync(join(testRoot, dirname(importerPath)));
    for (const specifier of [...dynamicFixtureSpecifiers(source), ...computedFixtureSpecifiers(source, siblings)])
      dynamicFixtures.push(resolveFixture(testRoot, importerPath, specifier, { required: false }));
    for (const specifier of staticFixtureSpecifiers(source))
      read(resolveFixture(testRoot, importerPath, specifier, { required: files === fixtureFiles }), files);
    for (const { specifier, type, dynamic } of typedFixtureRequests(source)) {
      const fixture = resolveFixture(testRoot, importerPath, specifier, { required: !dynamic, type });
      if (dynamic) dynamicFixtures.push(fixture);
      else read(fixture, files);
    }
  };

  visit(normalizedEntry, entrySource, fixtureFiles);
  if (importsItselfAsModule(normalizedEntry, entrySource))
    dynamicFixtureFiles[`./${moduleBesideScript(normalizedEntry)}`] = entrySource;
  // The list grows while it is walked.
  for (const fixture of dynamicFixtures) read(fixture, dynamicFixtureFiles);
  return {
    entryFile: `./${normalizedEntry}`,
    fixtureFiles,
    dynamicFixtureFiles,
    ...(Object.keys(fixtureFiles).length === 0 &&
    Object.keys(dynamicFixtureFiles).length === 0 &&
    hasPinnedEntryValueSelfImport(`./${normalizedEntry}`, entrySource)
      ? { requiresEntrySelfImportGraph: true }
      : {}),
  };
}
