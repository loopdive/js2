// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9200) Valid syntax that TypeScript's parser misreads, parsed with a stand-in of the same length: every position, and
 * so the text of every function, stays. The node of a stand-in then gets back what the source says there.
 *
 * - A sloppy `let` that is a whole statement before a line break (`if (x) let⏎{}`). The body of an `if`, a loop, a
 *   `with` or a label is a Statement and never a LexicalDeclaration, so the `let` is a name and automatic semicolon
 *   insertion ends its statement (§12.10.1, §14.5). TypeScript parses a declaration that goes on after the break.
 * - An `in` inside the brackets of an array or a pattern in the head of a `for` (`for ([x = "a" in o] of y)`): an element
 *   is an AssignmentExpression[+In] (§13.2.4, §14.3.3). TypeScript keeps the head's own ban on `in` there.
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

/** A name of the length of `let`, whose letters no keyword holds. */
const LET_NAME = "\u00aa\u00aa\u00aa";

const letName = (start: number): StandIn => ({
  start,
  text: LET_NAME,
  restore: (node) => ts.isIdentifier(node) && Object.assign(node, { escapedText: "let" }) !== undefined,
});

/** `<=` binds as `in` does. */
const inOperator = (start: number): StandIn => ({
  start,
  text: "<=",
  restore: (node) =>
    node.kind === ts.SyntaxKind.LessThanEqualsToken &&
    Object.assign(node, { kind: ts.SyntaxKind.InKeyword }) !== undefined,
});

const LET_BEFORE_BREAK = /\blet[^\S\r\n]*(?:[\r\n\u2028\u2029]|\/[/*])/;
/** TypeScript's "',' expected", its answer to an `in` it does not read. */
const EXPECTED = 1005;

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
  const name = LET_BEFORE_BREAK.test(source.text) ? misreadLet(source, source) : undefined;
  return name === undefined ? undefined : letName(name);
}

/** Where the first misread `in` starts. */
function misreadIn(source: ts.SourceFile): number | undefined {
  const { parseDiagnostics } = source as { readonly parseDiagnostics?: readonly ts.Diagnostic[] };
  return parseDiagnostics?.find(
    ({ code, start }) =>
      code === EXPECTED &&
      /^in\b/.test(source.text.slice(start, start! + 3)) &&
      inBrackets(source, start!, source.text),
  )?.start;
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
