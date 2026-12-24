// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9101) A sloppy `let` that is a whole statement before a line break: `if (x) let⏎{}`. The body of an `if`, a loop, a
 * `with` or a label is a Statement and never a LexicalDeclaration, so a `let` there before a `{` or a name on the next
 * line is an identifier, and automatic semicolon insertion ends its statement (§12.10.1, §14.5). TypeScript parses a
 * declaration that goes on after the line break. A `let [` stays the SyntaxError the lookahead of §14.5 makes it.
 */
import { PositionMap } from "../position-map.js";
import { isStrictContext } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";

const LET = "let";

/** The space and comments between a `let` and what TypeScript takes for its pattern. */
interface Gap {
  readonly start: number;
  readonly end: number;
}

/**
 * `source`, a Script, with a `;` after each such `let` in place of the space or the comment there: every offset stays.
 * The `;` may stand where a line ends, so the caller takes the lines from `source` ({@link keepSourceLines}).
 */
export const maskLetStatements = (source: string): string => endLetStatements(source).masked;

/** The same as an insertion, with the map back to `source`. */
export function insertLetSemicolons(source: string): { source: string; positionMap: PositionMap } {
  const ends = [...endLetStatements(source).ends].sort((a, b) => a - b);
  const pieces = [0, ...ends].map((from, index) => source.slice(from, ends[index]));
  const edits = ends.map((end) => ({ origStart: end, origEnd: end, newLength: 1 }));
  return { source: pieces.join(";"), positionMap: ends.length ? new PositionMap(edits) : PositionMap.identity() };
}

/** Give `file`, parsed from a mask of `source` that keeps its offsets, the lines of `source`. */
export function keepSourceLines(file: ts.SourceFile, source: string): void {
  // `getLineStarts` caches its answer in this property, which TypeScript's own type leaves out.
  (file as { lineMap?: readonly number[] }).lineMap = ts
    .createSourceFile(file.fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
    .getLineStarts();
}

/** One `let` for each parse: what TypeScript answers after the first is its recovery. */
function endLetStatements(source: string): { masked: string; ends: readonly number[] } {
  const ends: number[] = [];
  let masked = source;
  for (let gap = firstLetGap(masked); gap; gap = firstLetGap(masked)) {
    const blank = masked.slice(gap.start + 1, gap.end).replace(/[^\r\n\u2028\u2029]/g, " ");
    masked = `${masked.slice(0, gap.start)};${blank}${masked.slice(gap.end)}`;
    ends.push(gap.start);
  }
  return { masked, ends };
}

/** The first such `let`, but none inside a function, whose text would show the `;`. */
function firstLetGap(source: string): Gap | undefined {
  if (!/\blet[^\S\r\n]*(?:[\r\n\u2028\u2029]|\/[/*])/.test(source)) return undefined;
  const file = ts.createSourceFile("let-statements.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): Gap | undefined => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return undefined;
    const gap = ts.isVariableStatement(node) && isStatementBody(node) ? gapAfterLet(node, source) : undefined;
    return gap ?? ts.forEachChild(node, visit);
  };
  return isStrictContext(file, false) ? undefined : visit(file);
}

function gapAfterLet({ declarationList }: ts.VariableStatement, source: string): Gap | undefined {
  const start = declarationList.getStart();
  const [first] = declarationList.declarations;
  if (!source.startsWith(LET, start) || first === undefined || ts.isArrayBindingPattern(first.name)) return undefined;
  const gap = { start: start + LET.length, end: first.name.getStart() };
  return /[\r\n\u2028\u2029]/.test(source.slice(gap.start, gap.end)) ? gap : undefined;
}

/** Whether `statement` stands where the grammar has a Statement and no declaration. */
const isStatementBody = ({ parent }: ts.VariableStatement): boolean =>
  ts.isIfStatement(parent) ||
  ts.isIterationStatement(parent, false) ||
  ts.isWithStatement(parent) ||
  ts.isLabeledStatement(parent);
