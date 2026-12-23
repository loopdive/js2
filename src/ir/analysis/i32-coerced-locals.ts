// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure static analysis: which `let` / `const` locals of a function are provably
 * int32-valued at EVERY write (#1120, hardened by #1236 / #2789 / #1930).
 *
 * Moved out of `src/codegen/function-body.ts` (#3741) so the IR
 * front-end (`src/ir/from-ast.ts`) can reuse the SAME hardened proof without
 * importing the emit-heavy legacy function-body module — which would create an
 * import cycle (`codegen/index.ts` already imports `ir/`). No CodegenContext,
 * no emission: a `ts.FunctionLikeDeclaration` in, a `Set<string>` out. Same
 * precedent as `src/ir/analysis/loop-shape.ts`, which `from-ast.ts`
 * already imports for `isIncreasingStep` / `loopBodyMutatesIndexOrArray`.
 *
 * (#1930 three-question doctrine.) This is a **Q-CANON** matcher: "is the
 * local's VALUE always exactly a signed int32?" — so `+` / `-` / `*` are
 * deliberately rejected (see the `#1236` comment on `INT32_RESULT_OPERATORS`). Do
 * NOT copy arms in from the **Q-WRAP** matchers (`binary-ops.ts`'s
 * `isI32PureExpr`, `ir/from-ast.ts`'s `isI32WrapLowerable`), which answer the
 * different question "may this be evaluated in i32 GIVEN an enclosing ToInt32?"
 */
import { forEachChild, ts } from "../../ts-api.js";
import { directlyWrittenIdentifier, identifierWritesOf, isBindingSiteName } from "../../shared/binding-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { isI32LoopVarRead, type CheckedBounds } from "./loop-counter.js";
import { fitsInt32 } from "./counter-bounds.js";

/** A variable of a `let` or `const` statement: not of a loop head, a pattern or a catch clause. */
function isLetOrConstStatementVariable(node: ts.Node): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableStatement(node.parent.parent) &&
    isLetOrConstDeclarationList(node.parent.parent.declarationList)
  );
}

type Write =
  | { kind: "init"; expr: ts.Expression | undefined }
  | { kind: "assign"; expr: ts.Expression }
  | { kind: "compound"; op: ts.SyntaxKind };

/** Every write of each candidate local, its initializer first. A name that leaves the map is not promoted. */
type Candidates = Map<string, Write[]>;

/**
 * The `let` / `const` statement variables of `region`, each with its initializer.
 *
 * A name declared more than once is left out: the hoisting pre-pass and the per-scope codegen would see different
 * types for the same name. (#8639) So is a name that anything else declares: a parameter, a `var`, a loop head, a
 * pattern, a catch clause, a function or a class.
 */
function collectCandidates(decl: ts.FunctionLikeDeclaration, region: ts.Node): Candidates {
  const candidates: Candidates = new Map();
  const shadowed = new Set<string>();
  function visit(node: ts.Node): void {
    if (isFunctionScopeBoundary(node)) {
      // Its locals are its own; only a declaration's name binds here.
      if (ts.isFunctionDeclaration(node) && node.name) shadowed.add(node.name.text);
      return;
    }
    if (ts.isIdentifier(node) && isBindingSiteName(node)) {
      const { text, parent } = node;
      if (isLetOrConstStatementVariable(parent) && !candidates.has(text)) {
        candidates.set(text, [{ kind: "init", expr: parent.initializer }]);
      } else {
        shadowed.add(text);
      }
    }
    forEachChild(node, visit);
  }
  decl.parameters.forEach(visit);
  forEachChild(region, visit);
  for (const name of shadowed) candidates.delete(name);
  return candidates;
}

/**
 * Drops every candidate a nested function reads or writes. The closure-construction code builds the capture struct
 * from the candidate's declared type, so promoting the local afterwards would leave i32 reads in an f64 context
 * inside the closure (#1120: a `let` of a wrapper captured by an inner async function).
 */
function dropCaptured(region: ts.Node, candidates: Candidates): void {
  function visit(node: ts.Node, insideNested: boolean): void {
    if (insideNested && ts.isIdentifier(node)) candidates.delete(node.text);
    const nested = insideNested || isFunctionScopeBoundary(node);
    forEachChild(node, (child) => visit(child, nested));
  }
  forEachChild(region, (child) => visit(child, false));
}

/** `x++` / `x--` are `x += 1` / `x -= 1`, which leave int32 at its bounds: same rule as the compounds (#7411). */
const STEP_AS_COMPOUND: ReadonlyMap<ts.SyntaxKind, ts.SyntaxKind> = new Map([
  [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.PlusEqualsToken],
  [ts.SyntaxKind.MinusMinusToken, ts.SyntaxKind.MinusEqualsToken],
]);

function directWrite(node: ts.BinaryExpression | ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Write {
  if (!ts.isBinaryExpression(node)) return { kind: "compound", op: STEP_AS_COMPOUND.get(node.operator)! };
  const op = node.operatorToken.kind;
  // (#7394) Every compound operator is a write: `INT32_COMPOUND_OPERATORS` decides which keep the slot i32.
  return op === ts.SyntaxKind.EqualsToken ? { kind: "assign", expr: node.right } : { kind: "compound", op };
}

/**
 * Records every assignment and update of each candidate, and drops the candidates a pattern or a loop head writes:
 * those store element, property and key values that cannot be proven int32.
 */
function collectWrites(region: ts.Node, candidates: Candidates): void {
  function visit(node: ts.Node): void {
    if (isFunctionScopeBoundary(node)) return;
    const direct = directlyWrittenIdentifier(node);
    if (direct) {
      candidates.get(direct.text)?.push(directWrite(node as Parameters<typeof directWrite>[0]));
    } else {
      for (const { target } of identifierWritesOf(node)) candidates.delete(target.text);
    }
    forEachChild(node, visit);
  }
  forEachChild(region, visit);
}

function isInt32Literal(literal: ts.NumericLiteral): boolean {
  const value = Number(literal.text);
  return Number.isInteger(value) && fitsInt32(value);
}

/**
 * Binary operators whose result is a signed int32 or a boolean, whatever the operands.
 *
 * `>>>` is not among them: it returns uint32, which can sit above 2^31 (#1120 follow-up).
 *
 * #1236: neither are `+`, `-`, `*`. The arithmetic produces f64 in codegen, and the trailing `i32.trunc_sat_f64_s`
 * saturates instead of wrapping: `let s = 0; for (let i = 0; i < 1e6; i++) s = s + i;` would return 2147483647
 * instead of 499999500000. (Loop counters go through `detectI32LoopVar`, which proves the counter bounded.)
 */
const INT32_RESULT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

/**
 * Compound assignments that keep the local int32, whatever the right side. (#7411) `>>>=` is not among them: its
 * result is uint32. #1236: every other compound (`+=`, `/=`, `**=`, the logical ones) routes through f64 arithmetic
 * and a trailing `i32.trunc_sat_f64_s`, which truncates a fraction and saturates an overflow.
 */
const INT32_COMPOUND_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
]);

/**
 * True iff `expr` evaluates to a value that is already a signed 32-bit integer, so that the receiving local can be
 * i32 without changing the program's observable values. `proven` holds the candidates still taken to be int32.
 */
function isI32SafeExpr(expr: ts.Expression, proven: ReadonlySet<string>, checked: CheckedBounds | undefined): boolean {
  const inner = (operand: ts.Expression): boolean => isI32SafeExpr(operand, proven, checked);
  const isCounterRead = (operand: ts.Expression): boolean =>
    ts.isIdentifier(operand) && isI32LoopVarRead(operand, checked);
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isNonNullExpression(expr)
  ) {
    return inner(expr.expression);
  }
  if (ts.isNumericLiteral(expr)) return isInt32Literal(expr);
  if (ts.isIdentifier(expr)) return proven.has(expr.text) || isCounterRead(expr);
  if (ts.isBinaryExpression(expr)) return INT32_RESULT_OPERATORS.has(expr.operatorToken.kind);
  // (#7411) A candidate written by `++` / `--` is never i32-safe, so as a value only a loop counter's update is.
  if (ts.isPostfixUnaryExpression(expr)) return isCounterRead(expr.operand);
  if (!ts.isPrefixUnaryExpression(expr)) return false;
  switch (expr.operator) {
    case ts.SyntaxKind.PlusToken:
    case ts.SyntaxKind.TildeToken:
      return inner(expr.operand);
    case ts.SyntaxKind.MinusToken: {
      // (#1930 Slice 3, the #2789 fix in the scalar lane.) `-x` with `x === 0` is `-0`, which an i32 local
      // collapses to `+0`. Only `-<non-zero integer literal>` has no such hazard.
      const { operand } = expr;
      return ts.isNumericLiteral(operand) && isInt32Literal(operand) && Number(operand.text) !== 0;
    }
    case ts.SyntaxKind.PlusPlusToken:
    case ts.SyntaxKind.MinusMinusToken:
      return isCounterRead(expr.operand);
    default:
      return false;
  }
}

function isI32SafeWrite(write: Write, proven: ReadonlySet<string>, checked: CheckedBounds | undefined): boolean {
  if (write.kind === "compound") return INT32_COMPOUND_OPERATORS.has(write.op);
  // No initializer counts as 0, which is int32.
  return write.expr === undefined || isI32SafeExpr(write.expr, proven, checked);
}

/**
 * #1120: Detect locals that should be allocated as `i32` instead of `f64`
 * because every value flowing through them is constrained to a 32-bit
 * signed integer by explicit `| 0` (or other bitwise) coercion.
 *
 * The classic pattern, from the iterative Fibonacci benchmark, is:
 *
 *     let a = 0;
 *     let b = 1;
 *     for (let i = 0; i < n; i++) {
 *       const next = (a + b) | 0;   // every write is ToInt32-coerced
 *       a = b;
 *       b = next;
 *     }
 *
 * Each of `a`, `b`, and `next` only ever holds an int32, so allocating
 * them as f64 forces the compiler into a heavy `f64 -> ToInt32 -> f64`
 * round-trip on every iteration. By proving they are i32 we let the
 * binary-op layer collapse the loop body to native i32 arithmetic.
 *
 * Detection rules (conservative; any rule failing leaves the local as f64):
 *   1. Declared via `let` or `const` (not `var`, not module-global, not param).
 *   2. Initializer is i32-safe (see `isI32SafeExpr`).
 *   3. Every assignment / compound-assignment / increment/decrement to the
 *      local also produces an i32-safe value.
 *
 * The set is fixpoint-iterated because membership of one local can depend
 * on membership of another (e.g. `a = b; b = next;` requires all three
 * to reach the i32 set together).
 *
 * With `checked` it answers for the locals declared in that loop only: one outside may still hold what it got where
 * the checks failed.
 */
export function collectI32CoercedLocals(decl: ts.FunctionLikeDeclaration, checked?: CheckedBounds): Set<string> {
  if (!decl.body || !ts.isBlock(decl.body)) return new Set();
  const region = checked?.loop ?? decl.body;

  const candidates = collectCandidates(decl, region);
  dropCaptured(region, candidates);
  collectWrites(region, candidates);

  const proven = new Set(candidates.keys());
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, writes] of candidates) {
      if (proven.has(name) && !writes.every((write) => isI32SafeWrite(write, proven, checked))) {
        proven.delete(name);
        changed = true;
      }
    }
  }
  return proven;
}
