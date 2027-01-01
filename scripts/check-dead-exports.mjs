#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#3090, #8896) Dead code: every top-level declaration of the compiler's sources (`src/` and the packages of the
 * workspace, #10820) must be reachable from something that runs.
 *
 * - Roots: what the package publishes, the folders in ROOT_FOLDERS, and every file outside the sources that is not a
 *   test, with the helpers under `tests/` it imports. What only tests use is dead, but for TEST_SEAMS.
 * - A declaration reaches the names its text mentions, bound to a declaration of its own file or to an import. Names are
 *   compared without scopes, so a local variable can hide a dead declaration, but no live one is reported.
 * - A reachable declaration also reaches its file's top-level statements, which run with it.
 *
 * Usage: node scripts/check-dead-exports.mjs [--json]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { fileOfModule, isInSources, workspacePackages } from "./lib/workspace-packages.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE_ENTRIES = [
  "src/index.ts",
  "src/cli.ts",
  "src/runtime.ts",
  "src/optimize.ts",
  "src/threads.ts",
  "src/part-worker.ts",
];
/**
 * - `stdlib`: compiled from its text, by path.
 * - `link`: a reader of the whole object format, not only of what the linker needs today.
 * - `test262`: what the tests of the Prepared path are allowed to use.
 */
const ROOT_FOLDERS = /^src\/(?:(?:(?:node|wasi)\/)?stdlib|link|test262)\//;
/**
 * What runs below `tests/` alone and stays: where a test watches a Prepared compile from inside, which the compile itself
 * publishes to, and the ranking that the training run of a profile (tests/dogfood/) hands to the optimizer.
 */
const TEST_SEAMS = [
  ["src/ir/prepared-program/program-observation.ts", "subscribePreparedIrProgram"],
  ["src/emit/hot-calls.ts", "hottestOutlinedCalls"],
  // One pass over one function; the compiler runs them together, in the packed form.
  ["src/ir/passes/constant-fold.ts", "constantFold"],
  ["src/ir/passes/gvn-core.ts", "gvnCore"],
  ["src/ir/passes/simplify-cfg.ts", "simplifyCFG"],
  // For the page that calls `runPython`, as src/frontend/python/README.md says.
  ["src/runtime/webgpu-kernels.ts", "webgpuDevice"],
];
const USER_FOLDERS = ["scripts", "benchmarks", "examples", "website", "packages", "bench"];
const CODE = /\.(?:m?ts|mjs|js)$/;
const MODULE = "<module>";
const ALL = "*";

const isTest = (path) => /(?:^|\/)tests?\/|\.(?:test|spec)\.\w+$/.test(path);

function trackedCode(root) {
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "--", "src", "tests", ...USER_FOLDERS], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return listed
    .split("\n")
    .filter((path) => CODE.test(path) && !/\.(?:d|test|spec)\.\w+$/.test(path) && existsSync(join(root, path)));
}

/** The names a statement declares at the top level. */
function declaredNames(statement) {
  if (!ts.isVariableStatement(statement))
    return statement.name && ts.isIdentifier(statement.name) ? [statement.name.text] : [];
  const names = [];
  const add = (name) => {
    if (ts.isIdentifier(name)) names.push(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) add(element.name);
  };
  for (const { name } of statement.declarationList.declarations) add(name);
  return names;
}

const isDeclaration = (statement) =>
  ts.isFunctionDeclaration(statement) ||
  ts.isClassDeclaration(statement) ||
  ts.isInterfaceDeclaration(statement) ||
  ts.isTypeAliasDeclaration(statement) ||
  ts.isEnumDeclaration(statement) ||
  ts.isVariableStatement(statement);

const isMemberName = (node) => {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isTypeElement(parent)) && parent.name === node)
  );
};

/** What one file declares, imports and hands on. */
function readModule(path, text, resolveFile) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const file = {
    path,
    source,
    declarations: new Map(), // name -> statement
    imports: new Map(), // local name -> { path, name }
    exports: new Map(), // exported name -> { path, name }
    stars: [],
    imported: [], // files whose statements run with this one
    statements: [],
  };
  for (const statement of source.statements) {
    const specifier = statement.moduleSpecifier;
    const target = specifier && ts.isStringLiteral(specifier) ? resolveFile(path, specifier.text) : undefined;
    if (ts.isImportDeclaration(statement)) {
      if (!target) continue;
      const clause = statement.importClause;
      if (!clause) file.imported.push(target);
      if (clause?.name) file.imports.set(clause.name.text, { path: target, name: "default" });
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) file.imports.set(bindings.name.text, { path: target, name: ALL });
      else
        for (const { name, propertyName } of bindings?.elements ?? [])
          file.imports.set(name.text, { path: target, name: (propertyName ?? name).text });
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause) {
        if (target) file.stars.push(target);
      } else if (ts.isNamespaceExport(clause)) {
        if (target) file.exports.set(clause.name.text, { path: target, name: ALL });
      } else if (target || !specifier)
        for (const { name, propertyName } of clause.elements)
          file.exports.set(name.text, { path: target ?? path, name: (propertyName ?? name).text });
    } else if (isDeclaration(statement)) {
      for (const name of declaredNames(statement)) file.declarations.set(name, statement);
      if (statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword))
        file.exports.set("default", { path, name: declaredNames(statement)[0] ?? MODULE });
    } else {
      if (ts.isExportAssignment(statement)) file.exports.set("default", { path, name: MODULE });
      file.statements.push(statement);
    }
  }
  return file;
}

/**
 * Every top-level declaration of the sources that nothing reaches, as `{ path, name, line, statement }`, and every file
 * there that only hands on what others declare and that nothing imports from.
 */
export function deadDeclarations(root = REPO_ROOT) {
  const paths = trackedCode(root);
  const known = new Set(paths);
  const packages = workspacePackages(root);
  const resolveFile = (from, specifier) => {
    if (!specifier.startsWith(".")) {
      const file = fileOfModule(packages, specifier);
      return known.has(file) ? file : undefined;
    }
    const base = normalize(join(dirname(from), specifier));
    const candidates = [
      base,
      base.replace(/\.js$/, ".ts"),
      base.replace(/\.mjs$/, ".mts"),
      `${base}.ts`,
      `${base}/index.ts`,
    ];
    return candidates.find((path) => known.has(path));
  };
  const modules = new Map(
    paths.map((path) => [path, readModule(path, readFileSync(join(root, path), "utf8"), resolveFile)]),
  );

  const reached = new Set();
  const pending = [];
  const reach = (path, name) => {
    const key = `${path}#${name}`;
    if (reached.has(key)) return;
    reached.add(key);
    pending.push([path, name]);
  };
  const reachExport = (path, name, seen = new Set()) => {
    const file = modules.get(path);
    if (!file || seen.has(`${path}#${name}`)) return false;
    seen.add(`${path}#${name}`);
    if (name === ALL) {
      for (const exported of [...file.declarations.keys(), ...file.exports.keys()]) reachExport(path, exported, seen);
      for (const star of file.stars) reachExport(star, ALL, seen);
      reach(path, MODULE);
      return true;
    }
    const handedOn = file.exports.get(name);
    if (handedOn) reach(path, MODULE);
    if (handedOn && !(handedOn.path === path && handedOn.name === name)) {
      if (handedOn.name !== MODULE) reachExport(handedOn.path, handedOn.name, seen);
      return true;
    }
    if (file.declarations.has(name)) {
      reach(path, name);
      return true;
    }
    if (file.imports.has(name)) {
      const from = file.imports.get(name);
      return reachExport(from.path, from.name, seen);
    }
    const provided = file.stars.some((star) => reachExport(star, name, seen));
    if (provided) reach(path, MODULE);
    return provided;
  };
  const reachPath = (text) => {
    const path = normalize(text.replace(/^(?:\.{1,2}\/)+/, ""));
    if (isInSources(path) && known.has(path)) reachExport(path, ALL);
  };

  const visit = (file, node) => {
    if (ts.isIdentifier(node) && !isMemberName(node)) {
      const from = file.imports.get(node.text);
      if (from) {
        const { parent } = node;
        const member =
          from.name === ALL &&
          ((ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text) ||
            (ts.isQualifiedName(parent) && parent.left === node && parent.right.text));
        reachExport(from.path, member || from.name);
      } else if (file.declarations.has(node.text)) reach(file.path, node.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      const target = argument && ts.isStringLiteralLike(argument) && resolveFile(file.path, argument.text);
      if (target) reachExport(target, ALL);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const target = resolveFile(file.path, node.argument.literal.text);
      let first = node.qualifier;
      while (first && ts.isQualifiedName(first)) first = first.left;
      if (target) reachExport(target, first?.text ?? ALL);
    } else if (ts.isStringLiteralLike(node) && !isInSources(file.path)) reachPath(node.text);
    ts.forEachChild(node, (child) => visit(file, child));
  };

  for (const path of paths) {
    const isUser = !isInSources(path) && !isTest(path);
    if (isUser || PACKAGE_ENTRIES.includes(path) || ROOT_FOLDERS.test(path)) reachExport(path, ALL);
  }
  for (const [path, name] of TEST_SEAMS) reachExport(path, name);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [path, name] = next;
    const file = modules.get(path);
    if (name !== MODULE) {
      reach(path, MODULE);
      visit(file, file.declarations.get(name));
      continue;
    }
    for (const statement of file.statements) visit(file, statement);
    for (const imported of file.imported) reach(imported, MODULE);
  }

  return [...modules.values()]
    .filter(({ path }) => isInSources(path))
    .flatMap(({ path, source, declarations }) =>
      (declarations.size > 0 ? [...declarations] : [[MODULE, source]])
        .filter(([name]) => !reached.has(`${path}#${name}`))
        .map(([name, statement]) => ({
          path,
          name,
          line: source.getLineAndCharacterOfPosition(statement.getStart()).line + 1,
          statement,
        })),
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dead = deadDeclarations().map(({ path, name, line }) => ({ path, name, line }));
  if (process.argv.includes("--json")) console.log(JSON.stringify(dead, null, 2));
  else for (const { path, name, line } of dead) console.log(`${path}:${line} ${name}`);
  if (dead.length > 0) {
    console.error(
      `dead-exports gate: FAILED - ${dead.length} declaration(s) that nothing but tests can use. Delete them.`,
    );
    process.exit(1);
  }
  console.log("dead-exports gate: OK - every top-level declaration of the sources is used.");
}
