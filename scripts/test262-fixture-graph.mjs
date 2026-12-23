// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Shared Test262 fixture-graph discovery for the project and test262.fyi
// runners. This module deliberately performs no compilation and imports no
// optional test262.fyi code, so both verdict lanes can use one graph oracle.
import fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST262_ROOT = join(ROOT, "test262");
const NAMESPACE_TEST_PREFIX = "language/module-code/namespace/";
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
function maskCommentsAndTemplates(source) {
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
    if (char === "'" || char === '"') {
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
    /(?:^|[;\r\n])\s*(?:import(?:\s+(?!\s*[.(])|(?=[*{]))(?:(?:(?!;).)*?\bfrom\s*)?|export\s+(?:(?!;).)*?\bfrom\s*)(['"])([^'"]*_FIXTURE\.js)\1/gms;
  const specifiers = [];
  let match;
  while ((match = declaration.exec(masked)) !== null) specifiers.push(match[2]);
  return [...new Set(specifiers)];
}

/**
 * Return literal dynamic-import fixture specifiers. They are recorded
 * separately because js2's standalone backend cannot host `import()` yet;
 * treating them as eager static edges would silently change module semantics.
 */
export function dynamicFixtureSpecifiers(source) {
  const masked = maskCommentsAndTemplates(source);
  const dynamicImport = /\bimport\s*\(\s*(['"])([^'"]*_FIXTURE\.js)\1(?:\s*,[^)]*)?\)/gms;
  const specifiers = [];
  let match;
  while ((match = dynamicImport.exec(masked)) !== null) specifiers.push(match[2]);
  return [...new Set(specifiers)];
}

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
  if (!testPath.startsWith(NAMESPACE_TEST_PREFIX)) return false;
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

function resolveFixture(testRoot, importerPath, specifier, required = true) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    throw new Error(`fixture specifier must be relative in ${importerPath}: ${specifier}`);
  }
  const absolute = resolve(testRoot, dirname(importerPath), specifier);
  if (absolute !== testRoot && !absolute.startsWith(`${testRoot}${sep}`)) {
    throw new Error(`fixture escapes pinned Test262 test root in ${importerPath}: ${specifier}`);
  }
  const fixturePath = relative(testRoot, absolute).replaceAll("\\", "/");
  if (!fixturePath.endsWith("_FIXTURE.js")) {
    throw new Error(`invalid Test262 fixture path in ${importerPath}: ${specifier}`);
  }
  const exists = fs.existsSync(absolute) && fs.statSync(absolute).isFile();
  if (required && !exists) {
    throw new Error(`missing Test262 fixture imported by ${importerPath}: ${specifier}`);
  }
  return { absolute, fixturePath, exists };
}

/**
 * Read the reachable static Test262 fixture graph for one entry and separately
 * inventory literal dynamic fixture imports. Static keys stay rooted at the
 * pinned Test262 `test/` tree. Dynamic files are never promoted to static
 * edges; runners can reject an unsupported target without changing execution.
 */
export function discoverFixtureGraph(testPath, entrySource, { test262Root = TEST262_ROOT } = {}) {
  const normalizedEntry = normalizeTestPath(testPath);
  const testRoot = resolve(test262Root, "test");
  const fixtureFiles = {};
  const dynamicFixtureFiles = {};
  const visited = new Set();

  const visit = (importerPath, source) => {
    for (const specifier of dynamicFixtureSpecifiers(source)) {
      const { absolute, fixturePath, exists } = resolveFixture(testRoot, importerPath, specifier, false);
      // Dynamic imports are runtime edges, not eager compileMulti inputs. Some
      // parse-negative Test262 cases intentionally name a conventional
      // `empty_FIXTURE.js` which is absent because evaluation must never be
      // reached. Preserve the edge for standalone's honest #3494 verdict, but
      // do not let an unevaluated target abort discovery of the whole corpus.
      dynamicFixtureFiles[`./${fixturePath}`] = exists ? fs.readFileSync(absolute, "utf8") : null;
    }

    for (const specifier of staticFixtureSpecifiers(source)) {
      const { absolute, fixturePath } = resolveFixture(testRoot, importerPath, specifier);
      if (visited.has(fixturePath)) continue;
      visited.add(fixturePath);
      const fixtureSource = fs.readFileSync(absolute, "utf8");
      fixtureFiles[`./${fixturePath}`] = fixtureSource;
      visit(fixturePath, fixtureSource);
    }
  };

  visit(normalizedEntry, entrySource);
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

/** Every quoted `_FIXTURE.js` specifier of a source with an `import(`: `import(name)` may be given any of them. */
function loadableFixtureSpecifiers(masked) {
  return IMPORT_CALL.test(masked)
    ? [...masked.matchAll(/(['"])(\.\.?\/[^'"]*_FIXTURE\.js)\1/g)].map((match) => match[2])
    : [];
}

const IMPORT_CALL = /\bimport\s*\(/;

/**
 * (#8844) The fixtures an `import()` of the entry or of one of its fixtures may load, and those that these import: the
 * graph of the Prepared path, which evaluates such a module when it is imported. One that does not exist is left out;
 * its import rejects at run time. Undefined for a program without an `import()`.
 */
export function loadedFixtureFiles(testPath, entrySource, { test262Root = TEST262_ROOT } = {}) {
  const testRoot = resolve(test262Root, "test");
  const loaded = {};
  const passed = new Set();
  let importsAtRunTime = false;
  const visit = (importerPath, source, importerIsLoaded) => {
    const masked = maskCommentsAndTemplates(source);
    importsAtRunTime ||= IMPORT_CALL.test(masked);
    const loadable = new Set(loadableFixtureSpecifiers(masked));
    for (const specifier of new Set([...loadable, ...staticFixtureSpecifiers(source)])) {
      const { absolute, fixturePath, exists } = resolveFixture(testRoot, importerPath, specifier, false);
      const isLoaded = importerIsLoaded || loadable.has(specifier);
      if (!exists || Object.hasOwn(loaded, `./${fixturePath}`) || (!isLoaded && passed.has(fixturePath))) continue;
      const text = fs.readFileSync(absolute, "utf8");
      if (isLoaded) loaded[`./${fixturePath}`] = text;
      else passed.add(fixturePath);
      visit(fixturePath, text, isLoaded);
    }
  };
  visit(normalizeTestPath(testPath), entrySource, false);
  return importsAtRunTime ? loaded : undefined;
}
