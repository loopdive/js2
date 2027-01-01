// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * One file of Node's `lib/` as several programs, so that a compile names more than the first thing it refuses: the file
 * itself, its top-level code with every function emptied, and that code with one statement's functions put back.
 */
import { ts } from "../../../src/ts-api.ts";

export interface Variant {
  /** The statement whose functions are kept: `function parse`, `class Hash`, `line 120`. */
  readonly unit: string;
  readonly text: string;
}

interface Cut {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** What `cut` leaves of the lines it spans, so that a line number means the same in every variant. */
const linesOf = (text: string): string => text.replace(/[^\n]/g, "");

/** The cuts that empty every outermost function of `node`, and every class. */
function emptied(node: ts.Node, source: ts.SourceFile): Cut[] {
  const cuts: Cut[] = [];
  const cut = (start: number, end: number, open: string, close: string): void => {
    cuts.push({ start, end, text: `${open}${linesOf(source.text.slice(start, end))}${close}` });
  };
  const visit = (child: ts.Node): void => {
    if (ts.isClassLike(child)) return cut(child.members.pos, child.members.end, "", "");
    if (!ts.isFunctionLike(child) || !("body" in child) || !child.body) return ts.forEachChild(child, visit);
    const body = child.body as ts.ConciseBody;
    if (ts.isBlock(body)) cut(body.getStart(source), body.end, "{", "}");
    else cut(body.getStart(source), body.end, "(0", ")");
  };
  visit(node);
  return cuts;
}

function apply(text: string, cuts: readonly Cut[]): string {
  let result = "";
  let position = 0;
  for (const { start, end, text: replacement } of [...cuts].sort((a, b) => a.start - b.start)) {
    result += text.slice(position, start) + replacement;
    position = end;
  }
  return result + text.slice(position);
}

function unitName(statement: ts.Statement, source: ts.SourceFile): string {
  if (ts.isFunctionDeclaration(statement)) return `function ${statement.name!.text}`;
  if (ts.isClassDeclaration(statement)) return `class ${statement.name!.text}`;
  return `line ${source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1}`;
}

export const WHOLE = "whole file";
export const TOP_LEVEL = "top-level code";

/** The variants of the source `text` of a file, the whole file first. */
export function variantsOf(text: string): Variant[] {
  const source = ts.createSourceFile("lib.js", text, ts.ScriptTarget.Latest, true);
  const units = source.statements
    .map((statement) => ({ unit: unitName(statement, source), cuts: emptied(statement, source) }))
    .filter(({ cuts }) => cuts.length > 0);
  const without = (kept: string | undefined): string =>
    apply(
      text,
      units.filter(({ unit }) => unit !== kept).flatMap(({ cuts }) => cuts),
    );
  return [
    { unit: WHOLE, text },
    { unit: TOP_LEVEL, text: without(undefined) },
    ...units.map(({ unit }) => ({ unit, text: without(unit) })),
  ];
}
