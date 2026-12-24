// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9067) A package and all it loads as one file whose meaning is plain to an analysis. esbuild puts the files together;
 * the helpers it uses to connect them loop over names, so each use of one is written out here.
 */
import { SourceMap } from "node:module";
import { build, type Message } from "esbuild";
import ts from "typescript";

/** The function that the linked file calls with all that the package exports: whoever uses the package. */
export const PUBLISH = "__publish";

export interface LinkedPackage {
  readonly text: string;
  /** Where a position of `text` comes from: the file, and its line from 1. */
  placeOf(position: number): { readonly file: string; readonly line: number } | undefined;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const parse = (text: string): ts.SourceFile =>
  ts.createSourceFile("linked.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/** The call of the esbuild helper `name` that `node` is. */
const helperCall = (node: ts.Node | undefined, name: string): ts.CallExpression | undefined =>
  node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name
    ? node
    : undefined;

/** `var require_x = __commonJS({ "path"(exports, module) { … } })`. */
interface CommonJsModule {
  readonly statement: ts.VariableStatement;
  readonly name: string;
  readonly method: ts.MethodDeclaration;
}

function commonJsModule(statement: ts.Statement): CommonJsModule | undefined {
  if (!ts.isVariableStatement(statement)) return undefined;
  const [declaration] = statement.declarationList.declarations;
  const files = helperCall(declaration?.initializer, "__commonJS")?.arguments[0];
  if (!files) return undefined;
  const method = (files as ts.ObjectLiteralExpression).properties[0] as ts.MethodDeclaration;
  return { statement, name: (declaration!.name as ts.Identifier).text, method };
}

/**
 * The modules that run while the package loads, each after those it needs, as they stand in the file. Any other runs
 * where a function asks for it first, or is part of a circle.
 */
function runInOrder(source: ts.SourceFile, modules: ReadonlyMap<string, CommonJsModule>): ReadonlySet<string> {
  const inOrder = new Set<string>();
  const visit = (node: ts.Node, before: number): void => {
    if (ts.isFunctionLike(node) && !isCalledInPlace(node)) return;
    const callee = ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : "";
    const needed = modules.get(callee);
    if (needed && needed.statement.pos < before && !inOrder.has(callee)) {
      inOrder.add(callee);
      ts.forEachChild(needed.method.body!, (child) => visit(child, needed.statement.pos));
    }
    ts.forEachChild(node, (child) => visit(child, before));
  };
  for (const statement of source.statements) if (!commonJsModule(statement)) visit(statement, source.end);
  return inOrder;
}

function isCalledInPlace(node: ts.Node): boolean {
  let callee = node;
  while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

function moduleEdits({ statement, name, method }: CommonJsModule, isInOrder: boolean): Edit[] {
  const held = `module_${name}`;
  const parameters = method.parameters.map((each) => each.getText()).join(", ");
  const run = `(function (${parameters}) `;
  const passed = `(${held}.exports, ${held});`;
  const [before, after] = isInOrder
    ? [`const ${held} = { exports: {} }; function ${name}() { return ${held}.exports; }\n${run}`, `)${passed}`]
    : [
        `var ${held}; function ${name}() { if (!${held}) { ${held} = { exports: {} };\n${run}`,
        `)${passed} } return ${held}.exports; }`,
      ];
  const body = method.body!;
  return [
    { start: statement.getStart(), end: body.getStart(), text: before },
    { start: body.end, end: statement.end, text: after },
  ];
}

/** `__export(all, { name: () => value })` as a getter for each name. */
function exportText(call: ts.CallExpression): string {
  const [all, names] = call.arguments;
  return (names as ts.ObjectLiteralExpression).properties
    .map((each) => {
      const { name, initializer } = each as ts.PropertyAssignment;
      const key = JSON.stringify((name as ts.Identifier | ts.StringLiteral).text);
      return `Object.defineProperty(${all!.getText()}, ${key}, { get: ${initializer.getText()}, enumerable: true })`;
    })
    .join(";\n");
}

/** `__toESM(exports, isNode)`: the exports of a CommonJS file as an `import` of it sees them. */
function importText(call: ts.CallExpression): string {
  const [exports, isNode] = call.arguments.map((each) => each.getText());
  const wrapped = `{ __proto__: ${exports}, default: ${exports} }`;
  return isNode ? `(${wrapped})` : `(${exports}.__esModule ? ${exports} : ${wrapped})`;
}

/** `var __helper = …`, which esbuild puts in front of the code; a comment with its path starts the first file. */
function helpersOf(source: ts.SourceFile): ts.VariableStatement[] {
  const end = source.statements.findIndex(
    (each) => commonJsModule(each) || each.getFullText().trimStart().startsWith("//"),
  );
  return source.statements.slice(0, end === -1 ? undefined : end).filter(ts.isVariableStatement);
}

/** Fails where a helper is left that `editsOf` does not write out: without its definition, it would mean anything. */
function assertNoHelper(text: string, helpers: readonly ts.VariableStatement[]): void {
  const names = helpers.flatMap(({ declarationList }) =>
    declarationList.declarations.map(({ name }) => name.getText()),
  );
  const left = names.find((name) => new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}(?=\\()`).test(text));
  if (left) throw new Error(`the helper ${left} of esbuild is not written out`);
}

function editsOf(source: ts.SourceFile): Edit[] {
  const modules = new Map(
    source.statements.flatMap((each) => commonJsModule(each) ?? []).map((each) => [each.name, each]),
  );
  const inOrder = runInOrder(source, modules);
  const edits: Edit[] = [];
  const visit = (node: ts.Node): void => {
    const call = helperCall(node, "__export") ?? helperCall(node, "__toESM");
    if (call) {
      const text = helperCall(node, "__export") ? exportText(call) : importText(call);
      edits.push({ start: call.getStart(), end: call.end, text });
    } else ts.forEachChild(node, visit);
  };
  const helpers: readonly ts.Statement[] = helpersOf(source);
  for (const statement of source.statements)
    if (helpers.includes(statement)) edits.push({ start: statement.getStart(), end: statement.end, text: "" });
    else visit(statement);
  for (const module of modules.values()) edits.push(...moduleEdits(module, inOrder.has(module.name)));
  return edits.sort((a, b) => a.start - b.start);
}

/** Applies the edits, and gives the way back from a position of the result. */
function applied(text: string, edits: readonly Edit[]): { text: string; positionBefore(position: number): number } {
  const parts: { readonly at: number; readonly from: number; readonly isKept: boolean }[] = [];
  let result = "";
  let done = 0;
  const add = (part: string, from: number, isKept: boolean): void => {
    parts.push({ at: result.length, from, isKept });
    result += part;
  };
  for (const { start, end, text: replacement } of edits) {
    add(text.slice(done, start), done, true);
    add(replacement, start, false);
    done = end;
  }
  add(text.slice(done), done, true);
  const positionBefore = (position: number): number => {
    const part = parts.findLast(({ at }) => at <= position)!;
    return part.isKept ? part.from + position - part.at : part.from;
  };
  return { text: result, positionBefore };
}

const describe = ({ text, location }: Message): string => `${location?.file}:${location?.line}: ${text}`;

/** The package that `specifier` names for a file in `directory`, with Node's own modules left out. */
export async function linkPackage(specifier: string, directory: string): Promise<LinkedPackage> {
  const { outputFiles, warnings } = await build({
    stdin: {
      contents: `import * as api from ${JSON.stringify(specifier)}; ${PUBLISH}(api);`,
      resolveDir: directory,
    },
    absWorkingDir: directory,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "esnext",
    treeShaking: false,
    sourcemap: "external",
    outfile: "linked.js",
    write: false,
    logLevel: "silent",
  });
  const unresolved = warnings.filter(
    ({ id }) => id === "unsupported-dynamic-import" || id === "require-resolve-not-external",
  );
  if (unresolved.length > 0) throw new Error(unresolved.map(describe).join("\n"));
  const file = (ending: string): string => outputFiles.find(({ path }) => path.endsWith(ending))!.text;
  const source = parse(file(".js"));
  const map = new SourceMap(JSON.parse(file(".map")));
  const isCommonJs = source.statements.some(commonJsModule);
  const { text, positionBefore } = applied(source.text, editsOf(source));
  assertNoHelper(text, helpersOf(source));
  // Files of the `import` kind are strict, and their names are no properties of the global object. Of the others, only
  // those that say so are strict; what `import` files there are next to them is then taken for sloppy too.
  const before = isCommonJs ? "(function () {\n" : "";
  const after = isCommonJs ? "\n})();" : "\nexport {};";
  return {
    text: before + text + after,
    placeOf: (position) => {
      const { line, character } = source.getLineAndCharacterOfPosition(
        positionBefore(Math.max(0, position - before.length)),
      );
      const entry = map.findEntry(line, character);
      return "originalSource" in entry && entry.originalSource
        ? { file: entry.originalSource.replace(/^.*node_modules\//, ""), line: entry.originalLine + 1 }
        : undefined;
    },
  };
}
