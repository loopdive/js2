// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10164) What a test before a read says about the value of a name: where `typeof x === "string"` holds, `x` is a
// string for as long as nothing can store in it.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { leavesEarly } from "../../control-flow/jumps.js";
import { isInside } from "../loop-shape.js";
import { afterTest, inClause } from "./conditions.js";
import type { Known } from "./known.js";
import { codeAround } from "./start-up.js";

/** Code from `first` to `last` that runs only after a test of `condition`. */
export interface Tested {
  readonly condition: ts.Expression;
  readonly first: ts.Node;
  readonly last: ts.Node;
  /** What the variable `name`, which is `value`, is there. */
  readonly within: (name: string, value: Known) => Known;
}

const tested = (condition: ts.Expression, holds: boolean, first: ts.Node, last = first): Tested => ({
  condition,
  first,
  last,
  within: (name, value) => afterTest(name, value, condition, holds),
});

/** A function declaration, also behind a label, is there from the start of its block on, and can run before a test in it. */
const isHoisted = (node: ts.Node): boolean =>
  api.isFunctionDeclaration(node) || (api.isLabeledStatement(node) && isHoisted(node.statement));

/** The test that decides whether `node`, a part of a statement or an operator, runs. */
function testOf(node: ts.Node): Tested | undefined {
  const { parent } = node;
  if (api.isIfStatement(parent) && node !== parent.expression)
    return tested(parent.expression, node === parent.thenStatement, node);
  if (api.isConditionalExpression(parent) && node !== parent.condition)
    return tested(parent.condition, node === parent.whenTrue, node);
  if (api.isWhileStatement(parent) && node === parent.statement) return tested(parent.expression, true, node);
  if (api.isForStatement(parent) && parent.condition && node === parent.statement)
    return tested(parent.condition, true, node);
  if (api.isCaseOrDefaultClause(parent) && node !== (parent as Partial<ts.CaseClause>).expression && !isHoisted(node)) {
    const { parent: block } = parent;
    const within: Tested["within"] = (name, value) => inClause(name, value, parent);
    return { condition: block.parent.expression, first: block, last: block, within };
  }
  if (!api.isBinaryExpression(parent) || node !== parent.right) return undefined;
  const { kind } = parent.operatorToken;
  const isAnd = kind === api.SyntaxKind.AmpersandAmpersandToken;
  return isAnd || kind === api.SyntaxKind.BarBarToken ? tested(parent.left, isAnd, node) : undefined;
}

interface Exit {
  readonly condition: ts.Expression;
  readonly holds: boolean;
  readonly test?: Tested;
}

/** Index both kinds of early exit once. A name with stores only uses an `if` without an else. */
function indexExits(statements: readonly ts.Statement[]) {
  const exits: Exit[] = [];
  const count = new Map<ts.Node, number>();
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i]!;
    if (exits.length) count.set(statement, exits.length);
    const next = statements[i + 1];
    if (!next || !api.isIfStatement(statement)) continue;
    const { expression: condition, thenStatement, elseStatement } = statement;
    if (leavesEarly(thenStatement)) {
      const test = elseStatement ? undefined : tested(condition, false, next, statements.at(-1));
      exits.push({ condition, holds: false, test });
    } else if (leavesEarly(elseStatement)) exits.push({ condition, holds: true });
  }
  return { exits, count };
}

/** One index per analysis. Name narrowing needs nearest first, single-value tests use source order. */
export class PriorTests {
  readonly #blocks = new Map<ts.Node, ReturnType<typeof indexExits>>();

  exitsBefore(block: ts.Block | ts.SourceFile, at: ts.Node) {
    if (!this.#blocks.has(block)) this.#blocks.set(block, indexExits(block.statements));
    const { exits, count } = this.#blocks.get(block)!;
    return { exits, end: count.get(at) ?? 0 };
  }

  *before(node: ts.Node): Generator<Tested> {
    for (let at = node; at.parent; at = at.parent) {
      const test = testOf(at);
      if (test) yield test;
      const { parent } = at;
      if (!(api.isBlock(parent) || api.isSourceFile(parent)) || isHoisted(at)) continue;
      const { exits, end } = this.exitsBefore(parent, at);
      for (let i = end - 1; i >= 0; i--) {
        const { test } = exits[i]!;
        if (test) yield test;
      }
    }
  }
}

const mentions = (code: ts.Node, name: string): boolean =>
  api.isIdentifier(code) ? code.text === name : api.forEachChild(code, (each) => mentions(each, name)) === true;

/**
 * The tests that say something of `name` at this read. `stores` are all places that store in what `declaration` declares:
 * none can run between a test and the read, where all are elsewhere in the code that has the variable for itself.
 */
export function testsOn(
  prior: PriorTests,
  name: ts.Identifier,
  declaration: ts.Node,
  stores: readonly ts.Node[],
): readonly Tested[] {
  const code = codeAround(name);
  if (stores.length > 0 && [declaration, ...stores].some((each) => codeAround(each) !== code)) return [];
  const isKept = ({ condition, first, last }: Tested): boolean => {
    const isBehind = (node: ts.Node): boolean => node.pos >= first.pos && node.pos < last.end;
    // A variable that is declared behind the test hides the one that the test is about.
    if (isBehind(declaration) || !mentions(condition, name.text)) return false;
    const isBetween = (store: ts.Node): boolean => isBehind(store) || isInside(store, condition);
    return stores.length === 0 || (codeAround(first) === code && !stores.some(isBetween));
  };
  return [...prior.before(name)].filter(isKept);
}
