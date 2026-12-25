// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where code leaves the order it is written in (#9238). */
import { ts } from "../../ts-api.js";

/** Every path through `stmt`, a block, an `if` or a single statement, ends in a statement that `isEnd`. */
export function alwaysEndsIn(stmt: ts.Statement, isEnd: (last: ts.Statement) => boolean): boolean {
  if (isEnd(stmt)) return true;
  if (ts.isBlock(stmt)) {
    const last = stmt.statements.at(-1);
    return last !== undefined && alwaysEndsIn(last, isEnd);
  }
  // An `if` ends only when it has an else and BOTH arms do.
  return (
    ts.isIfStatement(stmt) &&
    stmt.elseStatement !== undefined &&
    alwaysEndsIn(stmt.thenStatement, isEnd) &&
    alwaysEndsIn(stmt.elseStatement, isEnd)
  );
}

/** Code behind the statement never runs right after it. */
export const leavesEarly = (statement: ts.Statement | undefined): boolean =>
  statement !== undefined &&
  alwaysEndsIn(
    statement,
    (last) => ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isBreakOrContinueStatement(last),
  );

export type JumpKind = ts.SyntaxKind.BreakStatement | ts.SyntaxKind.ContinueStatement;

const jumpsOf = new WeakMap<ts.IterationStatement, Map<JumpKind, readonly ts.BreakOrContinueStatement[]>>();

/** The `break`s that leave `loop`, or the `continue`s that go on with it. */
export function jumpsTo(loop: ts.IterationStatement, kind: JumpKind): readonly ts.BreakOrContinueStatement[] {
  if (!jumpsOf.has(loop)) jumpsOf.set(loop, new Map());
  const known = jumpsOf.get(loop)!;
  if (!known.has(kind)) known.set(kind, findJumps(loop, kind));
  return known.get(kind)!;
}

function findJumps(loop: ts.IterationStatement, kind: JumpKind): readonly ts.BreakOrContinueStatement[] {
  const labels = new Set<string>();
  for (let at: ts.Node = loop.parent; ts.isLabeledStatement(at); at = at.parent) labels.add(at.label.text);
  const jumps: ts.BreakOrContinueStatement[] = [];
  const visit = (node: ts.Node, isInner: boolean): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (node.kind === kind) {
      const jump = node as ts.BreakOrContinueStatement;
      if (jump.label ? labels.has(jump.label.text) : !isInner) jumps.push(jump);
    }
    const isNested =
      ts.isIterationStatement(node, false) || (kind === ts.SyntaxKind.BreakStatement && ts.isSwitchStatement(node));
    ts.forEachChild(node, (child) => visit(child, isInner || isNested));
  };
  visit(loop.statement, false);
  return jumps;
}

/** On the way from `jump` to `loop` it leaves, the `finally` blocks that run first. */
export function finallyBlocksOf(jump: ts.Node, loop: ts.IterationStatement): readonly ts.Block[] {
  const blocks: ts.Block[] = [];
  for (let at = jump; at !== loop; at = at.parent)
    if (ts.isTryStatement(at) && at.finallyBlock) blocks.push(at.finallyBlock);
  return blocks;
}
