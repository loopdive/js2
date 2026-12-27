// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9200) Valid syntax that TypeScript's parser misreads, parsed with a stand-in of the same length: every position, and
 * so the text of every function, stays. The node of a stand-in then gets back what the source says there.
 *
 * - A sloppy `let` that is a whole statement before a line break (`if (x) let⏎{}`). The body of an `if`, a loop, a
 *   `with` or a label is a Statement and never a LexicalDeclaration, so the `let` is a name and automatic semicolon
 *   insertion ends its statement (§12.10.1, §14.5). TypeScript parses a declaration that goes on after the break.
 * - (#9735, #10096) A contextual keyword spelled with an escape (a sloppy `l\u0065t⏎a;`, the field `\u0067et⏎a() {}`): the
 *   keyword has none (§5.1.5), so it is a name. TypeScript parses a declaration or a modifier.
 * - (#9735) A Script's `await` before `in` or `instanceof`, which no operand starts with. TypeScript reads an operator.
 * - An `in` inside the brackets of an array or a pattern in the head of a `for` (`for ([x = "a" in o] of y)`): an element
 *   is an AssignmentExpression[+In] (§13.2.4, §14.3.3). TypeScript keeps the head's own ban on `in` there.
 * - (#9251) A constructed `import.meta` (`new import.meta(…)`, `new import.meta.C(…)`), a MemberExpression (§13.3).
 *   TypeScript expects another expression after the `new`.
 */
import { isStrictContext } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";
import { parseNewerLetters } from "./newer-identifier-letters.js";

interface StandIn {
  readonly start: number;
  readonly text: string;
  /** Give `node`, whose text starts at `start`, its meaning; false: it is no such node. */
  readonly restore: (node: ts.Node) => boolean;
}

/** The name `name`, which the source spells as `spelling`, with letters that no keyword holds. */
const nameAt = (start: number, name: string, spelling = name): StandIn => ({
  start,
  text: "\u00aa".repeat(spelling.length),
  restore: (node) => ts.isIdentifier(node) && Object.assign(node, { escapedText: name }) !== undefined,
});

/** `<=` binds as `in` does. */
const inOperator = (start: number): StandIn => ({
  start,
  text: "<=",
  restore: (node) =>
    node.kind === ts.SyntaxKind.LessThanEqualsToken &&
    Object.assign(node, { kind: ts.SyntaxKind.InKeyword }) !== undefined,
});

/** Its restored node makes the file the Module that the stand-in hides. */
const importMeta = (start: number, text: string): StandIn => ({
  start,
  text: "$".repeat(text.length),
  restore: (node) => {
    if (!ts.isIdentifier(node)) return false;
    const { pos, flags, parent } = node;
    const meta = Object.assign(importMetaNode(start, text), { pos, flags, parent });
    const [slot] = Object.entries(parent).find(([, value]) => value === node)!;
    Object.assign(parent, { [slot]: meta });
    const source = node.getSourceFile() as ts.SourceFile & { readonly externalModuleIndicator?: unknown };
    Object.assign(source, {
      externalModuleIndicator: source.externalModuleIndicator ?? meta,
      flags: source.flags | IMPORT_META_FLAG,
    });
    return true;
  },
});

/** The node of the `import.meta` that `text` spells at `start`. */
function importMetaNode(start: number, text: string): ts.Expression {
  const file = ts.createSourceFile("m.js", " ".repeat(start) + text, ts.ScriptTarget.Latest, true);
  return (file.statements[0] as ts.ExpressionStatement).expression;
}

const LET_BEFORE_BREAK = /\blet[^\S\r\n]*(?:[\r\n\u2028\u2029]|\/[/*])/;
/** TypeScript's "',' expected", its answer to an `in` it does not read. */
const EXPECTED = 1005;
/** TypeScript's "Expression expected". */
const EXPRESSION_EXPECTED = 1109;
/** `NodeFlags.PossiblyContainsImportMeta`, which `ts` does not declare: the checker asks it for a file that holds one. */
const IMPORT_META_FLAG = 1 << 23;
/** TypeScript's "Keywords cannot contain escape characters". */
const ESCAPED_KEYWORD = 1260;
/** A word with at least one escape, as the source spells it. */
const ESCAPED_WORD = /^\w*(?:\\u(?:[\da-f]{4}|\{[\da-f]+\})\w*)+/i;
/** The contextual keywords that begin a declaration or a class element and are a name elsewhere. */
const LEADING_KEYWORDS: ReadonlySet<string> = new Set(["let", "static", "async", "get", "set", "accessor"]);
const AWAIT_BEFORE_OPERATOR = /\bawait\s+(?=in(?:stanceof)?\b)/;
const IMPORT_META = /^import\s*\.\s*meta\b/;

/** `parseNewerLetters`, with the misread places as the language reads them. */
export function parseMisreadSyntax(...args: Parameters<typeof ts.createSourceFile>): ts.SourceFile {
  const [fileName, text, ...options] = args;
  const standIns: StandIn[] = [];
  let source = parseNewerLetters(...args);
  // One misread place for each parse: what TypeScript answers after the first is its recovery.
  for (let next = misread(source); next; next = misread(source)) {
    standIns.push(next);
    const replaced = `${source.text.slice(0, next.start)}${next.text}${source.text.slice(next.start + next.text.length)}`;
    source = parseNewerLetters(fileName, replaced, ...options);
  }
  if (standIns.length === 0) return source;
  restoreNodes(source, new Map(standIns.map((standIn) => [standIn.start, standIn])));
  source.text = text;
  return source;
}

function restoreNodes(source: ts.SourceFile, standIns: ReadonlyMap<number, StandIn>): void {
  const visit = (node: ts.Node): void => {
    if (!standIns.get(node.getStart(source))?.restore(node)) ts.forEachChild(node, visit);
  };
  visit(source);
}

function misread(source: ts.SourceFile): StandIn | undefined {
  const operator = misreadIn(source);
  if (operator !== undefined) return inOperator(operator);
  const meta = misreadImportMeta(source);
  if (meta) return meta;
  const escaped = misreadEscapedName(source);
  if (escaped) return escaped;
  // In a Module `await` is no name.
  const awaited =
    !ts.isExternalModule(source) && AWAIT_BEFORE_OPERATOR.test(source.text) ? misreadAwait(source, source) : undefined;
  if (awaited) return nameAt(awaited.getStart(source), "await");
  const name = LET_BEFORE_BREAK.test(source.text) ? misreadLet(source, source) : undefined;
  return name === undefined ? undefined : nameAt(name, "let");
}

export const parseDiagnosticsOf = (source: ts.SourceFile): readonly ts.Diagnostic[] =>
  (source as { readonly parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];

/** Where the first misread `in` starts. */
function misreadIn(source: ts.SourceFile): number | undefined {
  return parseDiagnosticsOf(source).find(
    ({ code, start }) =>
      code === EXPECTED &&
      /^in\b/.test(source.text.slice(start, start! + 3)) &&
      inBrackets(source, start!, source.text),
  )?.start;
}

/** The first `import.meta` that TypeScript does not read as an expression. */
function misreadImportMeta(source: ts.SourceFile): StandIn | undefined {
  for (const { code, start } of parseDiagnosticsOf(source)) {
    const [text] = (code === EXPRESSION_EXPECTED && IMPORT_META.exec(source.text.slice(start))) || [];
    if (text) return importMeta(start!, text);
  }
  return undefined;
}

/** The first contextual keyword with an escape that TypeScript reads as the keyword. */
function misreadEscapedName(source: ts.SourceFile): StandIn | undefined {
  for (const { code, start } of parseDiagnosticsOf(source)) {
    const [spelling] = (code === ESCAPED_KEYWORD && ESCAPED_WORD.exec(source.text.slice(start))) || [];
    if (!spelling) continue;
    const name = withoutEscapes(spelling);
    // A strict `let` is reserved. The others are names of class elements, whose code is always strict.
    if (LEADING_KEYWORDS.has(name) && !(name === "let" && isStrictContext(tokenHolder(source, start!))))
      return nameAt(start!, name, spelling);
  }
  return undefined;
}

const withoutEscapes = (spelling: string): string =>
  spelling.replace(/\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi, (_, braced, four) =>
    String.fromCodePoint(Number.parseInt(braced ?? four, 16)),
  );

/** The innermost node of `node` that holds `position`. */
const tokenHolder = (node: ts.Node, position: number): ts.Node =>
  ts.forEachChild(node, (child) =>
    child.pos <= position && position < child.end ? tokenHolder(child, position) : undefined,
  ) ?? node;

/** The first `await` in `node` without an operand. */
function misreadAwait(node: ts.Node, source: ts.SourceFile): ts.AwaitExpression | undefined {
  if (ts.isAwaitExpression(node) && ts.isIdentifier(node.expression) && node.expression.getWidth(source) === 0)
    return node;
  return ts.forEachChild(node, (child) => misreadAwait(child, source));
}

/** Whether an array or a pattern below `node` holds `position`, or ends right before it without its closing bracket. */
function inBrackets(node: ts.Node, position: number, text: string): boolean {
  if (position < node.pos || text.slice(node.end, position).trim() !== "") return false;
  if (ts.isArrayLiteralExpression(node) || ts.isArrayBindingPattern(node) || ts.isObjectBindingPattern(node))
    return position < node.end || !/[\]}]$/.test(text.slice(0, node.end));
  return ts.forEachChild(node, (child) => inBrackets(child, position, text)) === true;
}

/** Where the first misread `let` in `node` starts. */
function misreadLet(node: ts.Node, source: ts.SourceFile): number | undefined {
  if (ts.isVariableStatement(node) && isStatementBody(node) && endsAtBreak(node, source) && !isStrictContext(node))
    return node.getStart(source);
  return ts.forEachChild(node, (child) => misreadLet(child, source));
}

/** Whether `statement` stands where the grammar has a Statement and no declaration. */
const isStatementBody = ({ parent }: ts.VariableStatement): boolean =>
  ts.isIfStatement(parent) ||
  ts.isIterationStatement(parent, false) ||
  ts.isWithStatement(parent) ||
  ts.isLabeledStatement(parent);

/** Whether `statement` is a `let` before a line break. A `let [` stays the SyntaxError that the lookahead of §14.5 makes it. */
function endsAtBreak({ declarationList }: ts.VariableStatement, { text }: ts.SourceFile): boolean {
  const start = declarationList.getStart();
  const [first] = declarationList.declarations;
  if (!text.startsWith("let", start) || first === undefined || ts.isArrayBindingPattern(first.name)) return false;
  return /[\r\n\u2028\u2029]/.test(text.slice(start, first.name.getStart()));
}
