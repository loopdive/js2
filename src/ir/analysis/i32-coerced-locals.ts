// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Pure static analysis: which `let` / `const` locals of a function are provably
 * int32-valued at EVERY write (#1120, hardened by #1236 / #2789 / #1930).
 *
 * Extracted verbatim from `src/codegen/function-body.ts` (#3741) so the IR
 * front-end (`src/ir/from-ast.ts`) can reuse the SAME hardened proof without
 * importing the emit-heavy legacy function-body module — which would create an
 * import cycle (`codegen/index.ts` already imports `ir/`). No CodegenContext,
 * no emission: a `ts.FunctionLikeDeclaration` in, a `Set<string>` out. Same
 * precedent as `src/ir/analysis/loop-shape.ts`, which `from-ast.ts`
 * already imports for `isIncreasingStep` / `loopBodyMutatesIndexOrArray`.
 *
 * (#1930 three-question doctrine.) This is a **Q-CANON** matcher: "is the
 * local's VALUE always exactly a signed int32?" — so `+` / `-` / `*` are
 * deliberately rejected (see the `#1236` comment inside `isI32SafeExpr`). Do
 * NOT copy arms in from the **Q-WRAP** matchers (`binary-ops.ts`'s
 * `isI32PureExpr`, `ir/from-ast.ts`'s `isI32WrapLowerable`), which answer the
 * different question "may this be evaluated in i32 GIVEN an enclosing ToInt32?"
 */
import { forEachChild, ts } from "../../ts-api.js";
import { isBindingSiteName } from "../../shared/binding-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { isI32LoopVarRead, type CheckedBounds } from "./loop-counter.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { isFunctionScopeBoundary } from "./ast-scope.js";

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

/**
 * Drops every candidate inside an assignment target (the left side of `[…] = …` / `{…} = …`): destructuring writes
 * element and property values that cannot be proven int32. A member target writes no candidate.
 */
function dropDestructured(target: ts.Expression, candidates: Candidates): void {
  if (ts.isParenthesizedExpression(target) || ts.isSpreadElement(target)) {
    dropDestructured(target.expression, candidates);
  } else if (ts.isIdentifier(target)) {
    candidates.delete(target.text);
  } else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    dropDestructured(target.left, candidates); // a target with a default: `[a = 0] = …`
  } else if (ts.isArrayLiteralExpression(target)) {
    for (const element of target.elements) dropDestructured(element, candidates);
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const prop of target.properties) {
      if (ts.isPropertyAssignment(prop)) dropDestructured(prop.initializer, candidates);
      else if (ts.isShorthandPropertyAssignment(prop)) candidates.delete(prop.name.text);
      else if (ts.isSpreadAssignment(prop)) dropDestructured(prop.expression, candidates);
    }
  }
}

const isDestructuringTarget = (node: ts.Node): node is ts.ArrayLiteralExpression | ts.ObjectLiteralExpression =>
  ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);

/** Records every later write of each candidate, and drops the candidates written by destructuring or a loop head. */
function collectWrites(region: ts.Node, candidates: Candidates): void {
  // (#7394) `(x) /= 4` and `x! %= 3` write `x` like the bare forms.
  const record = (target: ts.Expression, write: Write): void => {
    const name = skipTransparentExpressions(target);
    if (ts.isIdentifier(name)) candidates.get(name.text)?.push(write);
  };
  function visit(node: ts.Node): void {
    if (isFunctionScopeBoundary(node)) return;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken && isDestructuringTarget(node.left)) {
        dropDestructured(node.left, candidates);
      } else if (op === ts.SyntaxKind.EqualsToken) {
        record(node.left, { kind: "assign", expr: node.right });
      } else if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
        // (#7394) Every compound operator is a write: `isCompoundI32Safe` decides which keep the slot i32.
        record(node.left, { kind: "compound", op });
      }
    } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      // The head writes an opaque element or key on each iteration. (`for (let x of …)` declares a fresh `x`.)
      if (!ts.isVariableDeclarationList(node.initializer)) dropDestructured(node.initializer, candidates);
    } else if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
      // (#7411) `x++` / `x--` are `x += 1` / `x -= 1`, which leave int32 at its bounds: same rule as the compounds.
      if (node.operator === ts.SyntaxKind.PlusPlusToken) {
        record(node.operand, {
          kind: "compound",
          op: ts.SyntaxKind.PlusEqualsToken,
        });
      } else if (node.operator === ts.SyntaxKind.MinusMinusToken) {
        record(node.operand, {
          kind: "compound",
          op: ts.SyntaxKind.MinusEqualsToken,
        });
      }
    }
    forEachChild(node, visit);
  }
  forEachChild(region, visit);
}

const numericLiteralValue = (literal: ts.NumericLiteral): number => Number(literal.text.replace(/_/g, ""));

function isInt32Literal(literal: ts.NumericLiteral): boolean {
  const value = numericLiteralValue(literal);
  return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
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

/** Same guard as `inferNumericReturnTypes`: a deeper tree counts as not safe. */
const MAX_I32_SAFE_DEPTH = 64;

/**
 * True iff `expr` evaluates to a value that is already a signed 32-bit integer, so that the receiving local can be
 * i32 without changing the program's observable values. `proven` holds the candidates still taken to be int32.
 */
function isI32SafeExpr(
  expr: ts.Expression,
  proven: ReadonlySet<string>,
  checked: CheckedBounds | undefined,
  depth = 0,
): boolean {
  if (depth > MAX_I32_SAFE_DEPTH) return false;
  const inner = (operand: ts.Expression): boolean => isI32SafeExpr(operand, proven, checked, depth + 1);
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isNonNullExpression(expr)
  ) {
    return inner(expr.expression);
  }
  if (ts.isNumericLiteral(expr)) return isInt32Literal(expr);
  if (ts.isIdentifier(expr)) return proven.has(expr.text) || isI32LoopVarRead(expr, checked);
  if (ts.isBinaryExpression(expr)) return INT32_RESULT_OPERATORS.has(expr.operatorToken.kind);
  if (ts.isPostfixUnaryExpression(expr))
    return ts.isIdentifier(expr.operand) && isI32LoopVarRead(expr.operand, checked);
  if (!ts.isPrefixUnaryExpression(expr)) return false;
  switch (expr.operator) {
    case ts.SyntaxKind.PlusToken:
    case ts.SyntaxKind.TildeToken:
      return inner(expr.operand);
    case ts.SyntaxKind.MinusToken:
      // (#1930 Slice 3, the #2789 fix in the scalar lane.) `-x` with `x === 0` is `-0`, which an i32 local
      // collapses to `+0`. Only `-<non-zero integer literal>` has no such hazard.
      return ts.isNumericLiteral(expr.operand) && inner(expr.operand) && numericLiteralValue(expr.operand) !== 0;
    case ts.SyntaxKind.PlusPlusToken:
    case ts.SyntaxKind.MinusMinusToken:
      // (#7411) A candidate written by `++` / `--` is never i32-safe, so only a loop counter qualifies.
      return ts.isIdentifier(expr.operand) && isI32LoopVarRead(expr.operand, checked);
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

  // Membership of one local can depend on another (`a = b; b = next;`): start with all, remove until stable.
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
