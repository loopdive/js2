// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Writes `src/frontend/typescript-syntax`: the parser, scanner, node factory, syntax tests and module lookup of the
// installed `typescript` package, without its type checker, emitter and editor services (#9863).
//   node scripts/import-typescript-syntax.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript";

/** The files of TypeScript whose public names the copy exports, all of them. */
const EXPORTED_FILES = new Set(
  [
    "types",
    "scanner",
    "parser",
    "utilities",
    "utilitiesPublic",
    "factory/nodeFactory",
    "factory/nodeTests",
    "factory/emitHelpers",
    "factory/utilities",
    "factory/utilitiesPublic",
  ].map((name) => `src/compiler/${name}.ts`),
);
/** Public names of those files that would bring in what the copy leaves out. */
const LEFT_OUT = new Set(["createSourceMapSource"]);
/** Other names: of other files, not public, or `SyntaxKind`, which the bundle has among the lines of `tracing.ts`. */
const EXPORTED_NAMES = [
  "SymbolObject",
  "SyntaxKind",
  "bindSourceFile",
  "flattenDiagnosticMessageText",
  "forEachDynamicImportOrRequireCall",
  "getErrorSpanForNode",
  "getImpliedNodeFormatForFileWorker",
  "getJSXImplicitImportBase",
  "getJSXRuntimeImport",
  "getSetExternalModuleIndicator",
  "isAccessExpression",
  "isFileProbablyExternalModule",
  "libMap",
  "parseJsonConfigFileContent",
  "preProcessFile",
  "readConfigFile",
  "resolveModuleName",
  "resolveTripleslashReference",
  "skipParentheses",
  "version",
];

/** The classes of nodes and symbols with the methods and with `text`, as the package has them. It adds them with its editor services. */
const NODE_CLASSES = {
  getNodeConstructor: "NodeObject",
  getTokenConstructor: "TokenObject",
  getIdentifierConstructor: "IdentifierObject",
  getPrivateIdentifierConstructor: "PrivateIdentifierObject",
  getSourceFileConstructor: "SourceFileObject",
  getSymbolConstructor: "SymbolObject",
};
/** The methods of those classes that serve an editor. */
const isForEditors = (node) => ts.isMethodDeclaration(node) && /^get.*(?:JsDoc|Documentation)/.test(node.name.text);

const COPY = join(import.meta.dirname, "../src/frontend/typescript-syntax");
const lib = dirname(createRequire(import.meta.url).resolve("typescript"));
const text = readFileSync(join(lib, "typescript.js"), "utf8");
const FILE = "typescript.js";
const file = ts.createSourceFile(FILE, text, ts.ScriptTarget.ESNext, true);

const checker = ts
  .createProgram(
    [FILE],
    { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext },
    {
      getSourceFile: (name) => (name === FILE ? file : undefined),
      getDefaultLibFileName: () => "",
      writeFile: () => {},
      getCurrentDirectory: () => "",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
      fileExists: (name) => name === FILE,
      readFile: () => undefined,
    },
  )
  .getTypeChecker();

/** The function around the whole package. */
const { body } = file.statements[1].expression.expression.expression;

const boundNames = (name) =>
  ts.isIdentifier(name) ? [name] : name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : boundNames(e.name)));

/** What each top-level statement declares. */
const declaredBy = new Map();
for (const statement of body.statements) {
  if (ts.isFunctionDeclaration(statement)) declaredBy.set(statement.name.text, statement);
  if (ts.isVariableStatement(statement))
    for (const { name } of statement.declarationList.declarations)
      for (const { text: bound } of boundNames(name)) declaredBy.set(bound, statement);
}

/** The variable that a statement such as `((Debug2) => { ... })(Debug || (Debug = {}))` or `_Version.zero = ...` fills. */
function filledBy(statement) {
  if (!ts.isExpressionStatement(statement)) return undefined;
  let target = statement.expression;
  if (ts.isCallExpression(target)) target = target.arguments[0];
  while (target && !ts.isIdentifier(target))
    target = ts.isBinaryExpression(target)
      ? target.left
      : ts.isPropertyAccessExpression(target)
        ? target.expression
        : undefined;
  return target?.text;
}
const filling = Map.groupBy(body.statements, filledBy);

const isPropertyName = (node) => {
  const { parent } = node;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  const isNamed = ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent);
  return parent.name === node && (isNamed || ts.isMethodDeclaration(parent));
};

/** The top-level variables and functions that a statement names. */
function namedIn(statement) {
  const names = new Set();
  const visit = (node) => {
    if (isForEditors(node)) return;
    if (ts.isIdentifier(node) && declaredBy.has(node.text) && !isPropertyName(node)) {
      const symbol = checker.resolveName(node.text, node, ts.SymbolFlags.Value, /*excludeGlobals*/ false);
      const scope =
        symbol && ts.findAncestor(symbol.valueDeclaration.parent, (n) => ts.isFunctionLike(n) || ts.isClassLike(n));
      if (scope === body.parent) names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(statement);
  return names;
}

/** The statements that the given names need, in the order of the package. */
function neededBy(roots) {
  const kept = new Set();
  const seen = new Set(roots);
  for (const name of seen)
    for (const statement of [declaredBy.get(name), ...(filling.get(name) ?? [])]) {
      if (kept.has(statement)) continue;
      kept.add(statement);
      for (const next of namedIn(statement)) seen.add(next);
    }
  return body.statements.filter((statement) => kept.has(statement));
}

/** The names that `typescript.d.ts` declares, with whether each has a value. */
function publicNames() {
  const declarations = ts.createSourceFile(
    "typescript.d.ts",
    readFileSync(join(lib, "typescript.d.ts"), "utf8"),
    ts.ScriptTarget.ESNext,
    true,
  );
  const names = new Map();
  for (const { body: block } of declarations.statements.filter(ts.isModuleDeclaration))
    for (const statement of block.statements) {
      const isType = ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
      const declared = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map(({ name }) => name.text)
        : [statement.name?.text];
      for (const name of declared) if (name) names.set(name, names.get(name) || !isType);
    }
  return names;
}

const sections = [...text.matchAll(/^\/\/ (src\/\S+)$/gm)];
const fileOf = (statement) => sections.findLast(({ index }) => index < statement.getStart())?.[1];

const names = publicNames();
const values = [...names.keys(), ...EXPORTED_NAMES]
  .filter((name) => declaredBy.has(name) && !LEFT_OUT.has(name))
  .filter((name) => EXPORTED_NAMES.includes(name) || EXPORTED_FILES.has(fileOf(declaredBy.get(name))));
const exported = [...new Set(values)].sort();

const statements = neededBy([...exported, "setObjectAllocator", ...Object.values(NODE_CLASSES)]);

/** The table of 2,000 messages with only those that the copy can report. */
const reported = new Set(
  statements.flatMap((s) => [...s.getText().matchAll(/\bDiagnostics\.(\w+)/g)].map(([, name]) => name)),
);
function withoutEditorMethods(statement, { members }) {
  const left = members.filter(isForEditors);
  const starts = [statement.getStart(), ...left.map(({ end }) => end)];
  const ends = [...left.map((method) => method.getFullStart()), statement.end];
  return starts.map((start, index) => text.slice(start, ends[index])).join("");
}
function textOf(statement) {
  const [table] = statement.declarationList?.declarations ?? [];
  if (table?.initializer && ts.isClassExpression(table.initializer))
    return withoutEditorMethods(statement, table.initializer);
  if (table?.name.text !== "Diagnostics") return statement.getText();
  const messages = table.initializer.properties.filter(({ name }) => reported.has(name.text));
  return `var Diagnostics = {\n${messages.map((message) => `  ${message.getText()}`).join(",\n")}\n};`;
}

const header = `// ${text.slice(0, text.indexOf("*/")).split("\n").slice(1, -1).join("\n// ")}
//
// Parts of TypeScript ${ts.version}, changed: chosen and joined by scripts/import-typescript-syntax.mjs. Do not edit.
`;
let section;
const code = statements.flatMap((statement) => {
  const from = fileOf(statement);
  const heading = from === section ? [] : [`\n// ${from}`];
  section = from;
  return [...heading, textOf(statement)];
});
const allocator = Object.entries(NODE_CLASSES).map(([name, made]) => `  ${name}: () => ${made},`);
const syntax = `${header}${code.join("\n")}

setObjectAllocator({
  ...objectAllocator,
${allocator.join("\n")}
});

export {
${exported.map((name) => `  ${name},`).join("\n")}
};
`;

const inCopy = new Set(exported);
const types = [...names].filter(([name, isValue]) => !isValue || inCopy.has(name)).map(([name]) => name);
const declarations = `${header}
import typescript from "typescript";
${types
  .sort()
  .map((name) => `export import ${name} = typescript.${name};`)
  .join("\n")}
`;

const check = process.argv.includes("--check");
for (const [name, content] of [
  ["syntax.js", syntax],
  ["syntax.d.ts", declarations],
]) {
  const path = join(COPY, name);
  if (!check) writeFileSync(path, content);
  else if (readFileSync(path, "utf8") !== content) {
    console.error(`${path} is not what this script writes from typescript ${ts.version}`);
    process.exitCode = 1;
  }
}
