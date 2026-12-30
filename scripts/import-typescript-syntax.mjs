// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Writes `src/frontend/typescript-syntax`: the parser, scanner, node factory, syntax tests and module lookup of the
// installed `typescript` package, without its type checker, emitter and editor services (#9863), and the declarations of
// the built-ins, without their comments (#10033).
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
  "versionMajorMinor",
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

/**
 * The declarations of ECMAScript's built-ins, of the files that declare something: `lib.es2015.d.ts` and the like only
 * refer to others. js2 knows a built-in, and the types of what it answers, by these.
 */
const ECMASCRIPT_LIBRARY = [
  "es5",
  "es2015.core",
  "es2015.collection",
  "es2015.generator",
  "es2015.iterable",
  "es2015.promise",
  "es2015.proxy",
  "es2015.reflect",
  "es2015.symbol",
  "es2015.symbol.wellknown",
  "es2016.array.include",
  "es2016.intl",
  "es2017.object",
  "es2017.string",
  "es2017.intl",
  "es2017.typedarrays",
  "es2017.date",
  "es2017.sharedmemory",
  "es2018.asyncgenerator",
  "es2018.asynciterable",
  "es2018.intl",
  "es2018.promise",
  "es2018.regexp",
  "es2019.array",
  "es2019.intl",
  "es2019.object",
  "es2019.string",
  "es2019.symbol",
  "es2020.bigint",
  "es2020.date",
  "es2020.intl",
  "es2020.number",
  "es2020.promise",
  "es2020.sharedmemory",
  "es2020.string",
  "es2020.symbol.wellknown",
  "es2021.intl",
  "es2021.promise",
  "es2021.string",
  "es2021.weakref",
  "es2022.array",
  "es2022.error",
  "es2022.intl",
  "es2022.object",
  "es2022.regexp",
  "es2022.string",
  "es2023.array",
  "es2023.collection",
  "es2023.intl",
  "es2024.arraybuffer",
  "es2024.collection",
  "es2024.string",
  "esnext.collection",
  "esnext.disposable",
  "esnext.float16",
];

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

/**
 * The text of a declaration file without its comments. Those that refer to another file, or mark the text as the default
 * library (`hasNoDefaultLib`, by which the compiler tells it from the program), stand first and stay.
 */
function withoutComments(name) {
  const source = readFileSync(join(lib, `lib.${name}.d.ts`), "utf8");
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, /*skipTrivia*/ false, ts.LanguageVariant.Standard, source);
  let kept = "";
  let inTemplate = false; // The types in one, as in `${number}px`, have no braces.
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (inTemplate && kind === ts.SyntaxKind.CloseBraceToken) kind = scanner.reScanTemplateToken(false);
    if (kind === ts.SyntaxKind.TemplateHead) inTemplate = true;
    if (kind === ts.SyntaxKind.TemplateTail) inTemplate = false;
    const part = scanner.getTokenText();
    const isComment = kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia;
    if (!isComment || part.startsWith("/// <reference ")) kept += part;
  }
  return kept.replace(/\s*\n\s*/g, "\n").trim();
}
const quoted = (content) => `\`${content.replace(/[\\`]|\$(?=\{)/g, "\\$&")}\``;
// (#9375) Let the compiler bind a global with all its overloads and augmentations, in source order.
// Only the two large static texts need an index. A change to the shape of the library must update it.
function libraryIndex(text) {
  const file = ts.createSourceFile("lib.d.ts", text, ts.ScriptTarget.ES2022);
  const rows = file.statements.map((statement) => {
    const declarations = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
    const [{ name }] = declarations;
    if (declarations.length !== 1 || !name || !ts.isIdentifier(name))
      throw new Error(`Expected one global name at ${statement.pos}`);
    return [name.escapedText, statement.end];
  });
  return JSON.stringify({ header: file.statements[0].getStart(file), rows });
}
const ecmascript = ECMASCRIPT_LIBRARY.map(withoutComments).join("\n");
const dom = withoutComments("dom");
const library = `${header}
export const ECMASCRIPT = ${quoted(ecmascript)};
export const DOM = ${quoted(dom)};
export const ECMASCRIPT_INDEX = ${libraryIndex(ecmascript)};
export const DOM_INDEX = ${libraryIndex(dom)};
export const DECORATORS = ${quoted(withoutComments("decorators"))};
export const LEGACY_DECORATORS = ${quoted(withoutComments("decorators.legacy"))};
`;
const libraryDeclarations = `${header}
export const ECMASCRIPT: string;
export const DOM: string;
interface LibraryIndex {
  readonly header: number;
  readonly rows: readonly (readonly [string, number])[];
}
export const ECMASCRIPT_INDEX: LibraryIndex;
export const DOM_INDEX: LibraryIndex;
export const DECORATORS: string;
export const LEGACY_DECORATORS: string;
`;

const check = process.argv.includes("--check");
for (const [name, content] of [
  ["syntax.js", syntax],
  ["syntax.d.ts", declarations],
  ["library.js", library],
  ["library.d.ts", libraryDeclarations],
]) {
  const path = join(COPY, name);
  if (!check) writeFileSync(path, content);
  else if (readFileSync(path, "utf8") !== content) {
    console.error(`${path} is not what this script writes from typescript ${ts.version}`);
    process.exitCode = 1;
  }
}
