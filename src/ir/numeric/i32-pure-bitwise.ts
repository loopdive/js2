// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#3758) Predicate for "this expression can be computed entirely via
 * genuine native i32 arithmetic/bitwise ops, with no ToInt32 dance
 * anywhere in the subtree" — the AST-level half of the IR i32-pure fast
 * path. `ir/from-ast.ts` holds the paired emitter (`emitI32PureExpr`),
 * which needs `LowerCtx`/`lowerExpr`/the IR builder and can't live here
 * without a circular import.
 *
 * === History: why this is careful about wrap vs. saturate ===
 *
 * A prior version of this fast path (#3745) computed an i32-pure operand by
 * lowering it via the EXISTING f64 arithmetic (unchanged) and then applying
 * `i32.trunc_sat_f64_s` to the f64 RESULT — treating "both operands are
 * already bounded" as license to treat their SUM/PRODUCT as bounded too.
 * That is false: two int32-range operands can sum to a value outside
 * int32 range (e.g. an accumulator like `fib`'s `(a + b) | 0` — both `a`
 * and `b` individually stay in range, but `a + b` routinely does not).
 * ECMA-262 ToInt32 WRAPS such a value modulo 2^32; `i32.trunc_sat_f64_s`
 * SATURATES to INT32_MIN/MAX instead. The four-lane sanitizer probe caught
 * the divergence on the `fib` benchmark and the commit was reverted — see
 * `plan/issues/3745-*.md` and the revert commit for the measured repro.
 *
 * The fix (this module + `emitI32PureExpr`) never uses trunc_sat as a
 * substitute for arithmetic. Leaves (a proven-bounded identifier, an
 * in-range literal, or the result of a nested bitwise/shift/comparison —
 * ALWAYS int32-range by ECMA-262 spec regardless of ITS OWN operands) are
 * safe to obtain via `i32.trunc_sat_f64_s`, because a leaf's value is
 * independently proven bounded, not inferred from its parts. But `+`/`-`/
 * bounded-`*` COMPOSITIONS of pure operands are computed via genuine
 * NATIVE `i32.add`/`i32.sub`/`i32.mul` (added in `ir/nodes.ts`), which wrap
 * modulo 2^32 exactly like ToInt32 does — never via trunc_sat.
 *
 * (#8485) Native i32 arithmetic is exact mod 2^32, but JS computes `+`, `-`
 * and `*` in f64, which rounds past 2^53. So every intermediate result carries
 * a bound on its magnitude (`exactArithmeticMagnitude`), and an expression in
 * which one may pass 2^53 is not pure: `x * 31` is (2^36), `x * y` is not
 * (2^62), nor is `x * 65599 * 65599` (2^63), although each of its factors is a
 * small literal. Legacy's `isI32PureExpr` (`src/codegen/binary-ops.ts`) uses
 * the same function.
 *
 * Deliberately excludes `>>>` results as a "safe unconditional leaf": its
 * value range is [0, 2^32), which does NOT fit signed `i32.trunc_sat_f64_s`
 * semantics for values >= 2^31 (mirrors legacy's own established special
 * -casing of `>>>` as a result op, e.g. `binary-ops.ts`'s `bitwiseI32`
 * excludes `>>>` as the outer result op for the same reason).
 *
 * Call expressions are excluded as leaves — with ONE proven exception
 * (#3931): a `recv.charCodeAt(i)` read inside a recognised canonical
 * char-read loop. That gap was left open here deliberately, because closing
 * it needs the "provably in-bounds" proof of legacy's #2682
 * (`matchHoistedCharRead` / `detectCanonicalCharReadLoop`) rather than a
 * guess, and porting it hastily into #3758 is exactly the kind of shortcut
 * that caused the #3745 revert. `ir/strings/char-read-loop.ts` now carries that
 * proof: inside such a loop `0 <= i < recv.length` holds at every read, so
 * the §22.1.3.3 NaN result is unreachable and the read is a u16 — ALWAYS
 * int32-range, hence a genuine bounded leaf in exactly the sense the header
 * above requires. Every OTHER call expression still returns false.
 */
import {
  identifierWritesOf,
  isBindingSiteName,
  isLexicalBindingWrite,
  isNonReferenceName,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import { collectI32CoercedLocals } from "../analysis/i32-coerced-locals.js";
import { detectI32LoopVar, type CheckedBounds } from "../analysis/loop-counter.js";
import { matchProvenCharRead, type ProvenCharReads } from "../strings/char-read-loop.js";

/** Names (function-wide) proven to always hold a clean int32 value when read. */
export type I32PureNames = ReadonlySet<string>;

const FUNCTION_SCOPE_KINDS = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isAccessor(node) ||
  ts.isConstructorDeclaration(node);

/**
 * Union of `collectI32CoercedLocals` (mutated/const locals whose every
 * write is bitwise-coerced or an in-range literal) and every `for` counter
 * `detectI32LoopVar` accepts. With `checked`, the names that count inside that
 * loop because of locals declared in it.
 * Computed once per top-level function declaration; nested functions get
 * their own independent set (never merged with an outer scope's).
 * (#8049) Minus every name of a local held in the dynamic carrier (`carrier`):
 * a read of it is the carrier, not an f64 a leaf narrows, whatever the proofs
 * say of its writes (a counter the body also stores a dynamic value into).
 *
 * (#8416) The consumers ask by name, so a name counts only where it means proven variables alone: every declaration of
 * it in the function is one, every read of it is in the scope of one, and a local that copies another name counts only
 * if that name does. A function declared outside every such scope may have the name (#8639): no read means it. Both
 * proofs have checked the stores into their variables.
 * (#8433) A plain `let u;` starts as `undefined`, so it is none; nor is a module binding a function stores into: the
 * proofs read only the module init's own writes, not `function f() { u = 5e9; }`.
 */
export function computeI32PureNames(
  fn: ts.FunctionLikeDeclaration,
  carrier: (declaration: ts.VariableDeclaration) => boolean = () => false,
  checked?: CheckedBounds,
): I32PureNames {
  if (!fn.body || !ts.isBlock(fn.body)) return new Set();
  const region = checked?.loop ?? fn.body;
  const coerced = collectI32CoercedLocals(fn, checked);
  const scopes = new Map<string, ts.Node[]>();
  const proven = new Set<ts.Node>();
  const refused = new Set<string>();
  const copies: { readonly name: string; readonly source: string }[] = [];

  const collect = (node: ts.Node): void => {
    if (FUNCTION_SCOPE_KINDS(node)) return; // nested scope — independent
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const loop = counterLoop(node, checked);
      const scope = loop ?? (coerced.has(node.name.text) ? coercedScope(node) : undefined);
      if (scope && (node.initializer || node.type) && !carrier(node)) {
        proven.add(node);
        const { text } = node.name;
        scopes.set(text, [...(scopes.get(text) ?? []), isHoisted(node) ? fn : scope]);
      }
    }
    forEachChild(node, collect);
  };
  collect(region);
  if (scopes.size === 0) return new Set();

  const check = (node: ts.Node, nested: boolean): void => {
    const inNested = nested || FUNCTION_SCOPE_KINDS(node);
    if (ts.isIdentifier(node) && !inNested) {
      if (isBindingSiteName(node) ? !proven.has(node.parent) : !isNonReferenceName(node) && !isInScope(node))
        refused.add(node.text);
    } else if (!nested && ts.isFunctionDeclaration(node) && node.name && isInScope(node.name)) {
      refused.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && proven.has(node)) copy(node.name as ts.Identifier, node.initializer);
    else
      for (const write of identifierWritesOf(node)) {
        copy(write.target, write.kind === "value" ? write.expr : undefined);
      }
    forEachChild(node, (child) => check(child, inNested));
  };
  const isInScope = ({ text, pos, end }: ts.Identifier): boolean =>
    scopes.get(text)?.some((scope) => scope.pos <= pos && end <= scope.end) !== false;
  const copy = ({ text: name }: ts.Identifier, value: ts.Expression | undefined): void => {
    const source = value && copiedName(value);
    if (source !== undefined) copies.push({ name, source });
  };
  for (const parameter of fn.parameters) check(parameter, false);
  check(region, false);
  const owner = fn.body.statements[0]?.parent;
  if (owner && ts.isSourceFile(owner)) refuseFunctionWrites(owner, refused);

  const names = new Set([...scopes.keys()].filter((name) => !refused.has(name)));
  for (let size = -1; size !== names.size; ) {
    size = names.size;
    for (const { name, source } of copies) if (!names.has(source)) names.delete(name);
  }
  return names;
}

/** Refuses every name a function of `source`, whose module init is asked about, stores into. */
function refuseFunctionWrites(source: ts.SourceFile, refused: Set<string>): void {
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (inFunction && ts.isIdentifier(node) && isLexicalBindingWrite(node)) refused.add(node.text);
    const nested = inFunction || FUNCTION_SCOPE_KINDS(node);
    forEachChild(node, (child) => visit(child, nested));
  };
  visit(source, false);
}

/** The loop whose counter `declaration` is, if `detectI32LoopVar` accepts it. */
function counterLoop({ parent: list }: ts.VariableDeclaration, checked?: CheckedBounds): ts.ForStatement | undefined {
  const loop = list.parent;
  return ts.isForStatement(loop) && loop.initializer === list && detectI32LoopVar(loop, checked) !== null
    ? loop
    : undefined;
}

/** The block of a `let` or `const` statement: `collectI32CoercedLocals` answers for those only. */
function coercedScope(declaration: ts.VariableDeclaration): ts.Node | undefined {
  const statement = declaration.parent.parent;
  return ts.isVariableStatement(statement) && !isHoisted(declaration) ? statement.parent : undefined;
}

function isHoisted({ parent: list }: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(list) && isVarDeclarationList(list);
}

/** The name whose value `value` is, perhaps after a unary operator. */
function copiedName(value: ts.Expression): string | undefined {
  const node = skipOuterExpressions(value);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return copiedName(node.operand);
  return ts.isIdentifier(node) ? node.text : undefined;
}

function peel(e: ts.Expression): ts.Expression {
  let inner: ts.Expression = e;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/** Bound on |value| of a ToInt32 result, and of a ToUint32 result (`>>>`). */
export const INT32_MAGNITUDE = 2 ** 31;
export const UINT32_MAGNITUDE = 2 ** 32;

/**
 * (#8485) Bound on |left `op` right| for `+`, `-` and `*` of two integers with
 * the given bounds, or Infinity when the result may pass 2^53. Up to there the
 * f64 result is the exact integer, so native i32 arithmetic (exact mod 2^32)
 * equals ToInt32 of it. Past it JS rounds and the two part: every intermediate
 * result needs this bound, not only the outermost one. Infinity marks an
 * operand that is not i32-computable at all, and stays Infinity.
 */
export function exactArithmeticMagnitude(op: ts.SyntaxKind, left: number, right: number): number {
  const isSum = op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.MinusToken;
  const bound = isSum ? left + right : op === ts.SyntaxKind.AsteriskToken ? left * right : Infinity;
  return bound <= 2 ** 53 ? bound : Infinity;
}

function isBitwiseOpKind(k: ts.SyntaxKind): boolean {
  return (
    k === ts.SyntaxKind.AmpersandToken ||
    k === ts.SyntaxKind.BarToken ||
    k === ts.SyntaxKind.CaretToken ||
    k === ts.SyntaxKind.LessThanLessThanToken ||
    k === ts.SyntaxKind.GreaterThanGreaterThanToken ||
    k === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
  );
}

/** Bitwise/shift ops whose result is safe to treat as an unconditional int32-range LEAF — excludes `>>>` (unsigned [0, 2^32) range doesn't fit signed trunc_sat). */
function isSignedBoundedBitwiseOpKind(k: ts.SyntaxKind): boolean {
  return (
    k === ts.SyntaxKind.AmpersandToken ||
    k === ts.SyntaxKind.BarToken ||
    k === ts.SyntaxKind.CaretToken ||
    k === ts.SyntaxKind.LessThanLessThanToken ||
    k === ts.SyntaxKind.GreaterThanGreaterThanToken
  );
}

/** Whether an expression may evaluate to a BigInt; none can where the lane has no BigInt value. */
export type MayBeBigInt = (e: ts.Expression) => boolean;

/** {@link computesWithBigInt}'s answers per predicate (a program's own); each is asked for at every nesting level. */
const computedWithBigInt = new WeakMap<MayBeBigInt, WeakMap<ts.Expression, boolean>>();

/**
 * Whether an operand `e` is computed from may be a BigInt. `undefined`: the program has no BigInt, and nothing is
 * asked. An operator's own type is not asked for, only its operands': the checker types a nested operator by typing
 * everything below it again, which is quadratic in a long chain.
 */
export function computesWithBigInt(e: ts.Expression, mayBeBigInt: MayBeBigInt | undefined): boolean {
  if (mayBeBigInt === undefined) return false;
  const inner = peel(e);
  let answers = computedWithBigInt.get(mayBeBigInt);
  if (answers === undefined) computedWithBigInt.set(mayBeBigInt, (answers = new WeakMap()));
  let found = answers.get(inner);
  if (found === undefined) {
    found = ts.isBinaryExpression(inner)
      ? computesWithBigInt(inner.left, mayBeBigInt) || computesWithBigInt(inner.right, mayBeBigInt)
      : ts.isPrefixUnaryExpression(inner) || ts.isPostfixUnaryExpression(inner)
        ? computesWithBigInt(inner.operand, mayBeBigInt)
        : mayBeBigInt(inner);
    answers.set(inner, found);
  }
  return found;
}

/**
 * True iff `e`, when evaluated, is provably computable via genuine native
 * i32 arithmetic with NO ToInt32 dance anywhere in the subtree — safe to
 * hand to `emitI32PureExpr` (in `ir/from-ast.ts`). See this module's header
 * comment for the wrap-vs-saturate soundness argument.
 * (#8377) The bitwise leaf holds for Numbers only: over BigInts the operator
 * answers a BigInt of any size, so `mayBeBigInt` vetoes it. (The names exclude
 * a BigInt local where they are computed.)
 */
export function isI32PureExprIR(
  e: ts.Expression,
  names: I32PureNames,
  charReads?: ProvenCharReads,
  mayBeBigInt?: MayBeBigInt,
): boolean {
  return i32PureMagnitude(e, names, charReads, mayBeBigInt) < Infinity;
}

/** Bound on |value| of an i32-pure expression (every step of it exact in f64), Infinity for any other one. */
function i32PureMagnitude(
  e: ts.Expression,
  names: I32PureNames,
  charReads: ProvenCharReads | undefined,
  mayBeBigInt: MayBeBigInt | undefined,
): number {
  const inner = peel(e);
  if (ts.isIdentifier(inner)) return names.has(inner.text) ? INT32_MAGNITUDE : Infinity;
  if (ts.isNumericLiteral(inner)) {
    const n = Number(inner.text.replace(/_/g, ""));
    return Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 ? Math.abs(n) : Infinity;
  }
  // (#3931) The ONE admitted call leaf: a proven-in-bounds `recv.charCodeAt(i)`
  // inside a canonical char-read loop. Its value is a u16 code unit — bounded
  // independently of anything else in the expression — and the proof makes the
  // NaN arm unreachable, so it is a leaf in the strict sense this module means.
  if (ts.isCallExpression(inner)) return matchProvenCharRead(inner, charReads) !== null ? 0xffff : Infinity;
  if (!ts.isBinaryExpression(inner)) return Infinity;
  const k = inner.operatorToken.kind;
  // A nested bitwise/shift (non-`>>>`) sub-expression's OWN result is
  // ALWAYS int32-range by ECMA-262 spec, independent of its own operands —
  // its correct computation is independently handled (unchanged) by the
  // existing bitwise lowering, so no recursion into ITS operands is needed
  // here to establish that ITS result is a safe leaf.
  if (isSignedBoundedBitwiseOpKind(k)) return computesWithBigInt(inner, mayBeBigInt) ? Infinity : INT32_MAGNITUDE;
  const left = i32PureMagnitude(inner.left, names, charReads, mayBeBigInt);
  return left === Infinity
    ? Infinity
    : exactArithmeticMagnitude(k, left, i32PureMagnitude(inner.right, names, charReads, mayBeBigInt));
}

/** The six bitwise/shift operator token kinds the outer fast-path gate applies to (including `>>>` — the OUTER op's own result-type handling is unchanged/unaffected by this module). */
export function isIrBitwiseOperatorToken(k: ts.SyntaxKind): boolean {
  return isBitwiseOpKind(k);
}
