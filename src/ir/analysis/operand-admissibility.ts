// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7144 — ONE spelling of AST→IR operand / write admissibility.
//
// `ir/from-ast` types each operator and each write by its operands'
// representations; the selector must refuse exactly the constructs that typing
// withdraws, or it claims a body that then demotes after the claim. Before
// #7144 the selector re-derived those rules by hand and the two spellings
// drifted (ten review rounds of #7113 found a new ring of claim-then-withdraw
// rows each time). These predicates are now the rule itself: from-ast calls
// them at its withdrawal sites over the families of the values it lowered
// (`irOperandFamily`), and the selector calls them over the families it can
// prove before lowering (`plannedClosureOperandFamily`). A family the selector
// cannot name is `unknown`, which every predicate refuses.

import type { UndefinedRead } from "../../checker/oracle.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { IrBinop } from "../core/nodes.js";
import { isPrimitiveLiteral } from "../objects/descriptor-literal.js";

/**
 * The value family an operand lowers to — the representation class the typing
 * gates below dispatch on, not a JS type.
 *
 * - `number` — an unboxed f64.
 * - `boolean` / `int32` — an i32 with / without a boolean proof (the `irBool`
 *   brand, a syntactically boolean operand). Both share the i32 carrier; only
 *   `boolean` boxes into the dynamic carrier.
 * - `string` — the backend-agnostic IR string.
 * - `dynamic` — the boxed-any carrier.
 * - `vec<number>` / `vec<other>` — a dense array of f64 / of anything else.
 * - `externref` — an extern-class value or a plain externref (nullable, with a
 *   `ref.is_null` test).
 * - `ref` / `nullable-ref` — a non-null / a `ref_null` struct reference.
 * - `reference` — a class / object / closure / callable / boxed value: may be
 *   `null` at runtime, carries a shape identity the families do not.
 * - `nullish` — the `null` literal. from-ast lowers one as an operand only of
 *   a {@link isNumericReaderOperator}, as ToNumber(null) = +0.
 * - `undefined` — a value `void x`: from-ast lowers it to the f64 NaN
 *   sentinel, which is right wherever ToNumber(undefined) is what the operator
 *   reads (`- * / %`, the relationals, the bitwise operators, an equality
 *   against an f64) and wrong wherever the VALUE is observed (any other
 *   equality, `+`, a box into the carrier, a slot write, a loose `== null`).
 * - `regexp` — (#7106 lever R3) a native static RegExp construction on a
 *   `native-regexp` lane. Only `+` beside a string reads it, as its
 *   `RegExp.prototype.toString` (`"/" + source + "/" + flags`).
 * - `other` — any other IR representation (unions, packed values, …).
 * - `unknown` — the selector has no proof. Refused by every predicate.
 */
export type OperandFamily =
  | "number"
  | "boolean"
  | "int32"
  | "string"
  | "dynamic"
  | "vec<number>"
  | "vec<other>"
  | "externref"
  | "ref"
  | "nullable-ref"
  | "reference"
  | "nullish"
  | "undefined"
  | "regexp"
  | "other"
  | "unknown";

/** The checker's number / string / boolean proof of a value ({@link classifyPrimitiveProof}). */
export type PrimitiveProof = "number" | "string" | "boolean" | "unprovable";

/** The flags of a type whose every value is a string. */
export const STRING_PROOF_FLAGS = ts.TypeFlags.StringLike | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping;

/**
 * #2781 (hybrid Row 7) — TS-type-keyed primitive classifier. The reusable
 * operand-type proof shared by the binary fast paths and the legacy pipeline's
 * unboxed locals (`src/legacy/ir-bridge/scalar-local-proof.ts`).
 *
 * Returns the provable primitive class of a TS type for the purpose of
 * discharging a fast-path safety predicate `P`:
 *   - `"number"`  — provably a pure number: `NumberLike` (`Number |
 *     NumberLiteral`, incl. numeric enum literals), or a union whose EVERY
 *     constituent is provably number.
 *   - `"string"`  — provably a pure string: `StringLike` (`String |
 *     StringLiteral`), template-literal / string-mapping types (always strings
 *     at runtime), or an all-string union.
 *   - `"boolean"` — provably a pure boolean: `BooleanLike`, or an all-boolean
 *     union (the intrinsic `boolean` is `true | false`).
 *   - `"unprovable"` — `any` / `unknown` / `object` / `bigint` / `symbol` /
 *     `null` / `undefined` / a MIXED union / intersections / anything else.
 *     Only the SAFE dynamic lowering is correct.
 *
 * CRITICAL (the Row-7 trap that parked two prior attempts): this keys on the TS
 * *type*, NEVER the lowered Wasm kind. `number`, `boolean` and `symbol` all
 * collapse to `i32` / `f64` at the Wasm level, so the kind cannot distinguish a
 * numeric-add operand from a boolean / `any` one.
 */
export function classifyPrimitiveProof(t: ts.Type): PrimitiveProof {
  // Union (incl. the intrinsic `boolean`, which is internally `true | false`):
  // every constituent must share the SAME provable class. Any unprovable
  // constituent, a mixed union, or an empty (`never`) union → unprovable.
  if (t.isUnion()) {
    let acc: PrimitiveProof | null = null;
    for (const c of t.types) {
      const cc = classifyPrimitiveProof(c);
      if (cc === "unprovable") return "unprovable";
      if (acc === null) acc = cc;
      else if (acc !== cc) return "unprovable";
    }
    return acc ?? "unprovable";
  }
  const f = t.flags;
  if (f & ts.TypeFlags.NumberLike) return "number";
  if (f & STRING_PROOF_FLAGS) return "string";
  if (f & ts.TypeFlags.BooleanLike) return "boolean";
  return "unprovable";
}

/**
 * The `+` operand proof (#2781): the checker's primitive proof, or the operand
 * produces the dynamic carrier (which takes the dynamic `+`), or (#7106 lever
 * R3) it is a native static RegExp, which concatenates as its ToString.
 */
export type AdditiveProof = PrimitiveProof | "dynamic" | "regexp";

/**
 * `tryLowerUndefinedCompare`'s `undefined` operand of a strict equality: the
 * unshadowed identifier `undefined` or a literal `void 0`. `=== void 0` is how
 * TypeScript and Babel emit `=== undefined`. (#7515) Parentheses and TS type
 * wrappers (`as`, `<T>`, `satisfies`, `!`) change no value, so the operand is
 * read through them; `isShadowed` is asked about the identifier inside.
 */
export function isUndefinedCompareOperand(
  expr: ts.Expression,
  isShadowed: (name: string, id: ts.Identifier) => boolean,
): boolean {
  const operand = skipOuterExpressions(expr);
  if (ts.isIdentifier(operand)) return operand.text === "undefined" && !isShadowed(operand.text, operand);
  return isVoidZero(operand);
}

/**
 * The identifier `undefined` reads the global value: no local of that name
 * (`locals`), and the compile's oracle proves the read `ambient` (#7439). "No
 * binding found" is not a proof: inside `with`, without an oracle, or for a
 * binding the resolver does not track, the answer is `unknown` and the read is
 * refused. The selector and the builder ask this one rule over their own scopes.
 */
export function isGlobalUndefinedIdentifier(
  id: ts.Identifier,
  locals: { has(name: string): boolean },
  undefinedReadOf: (id: ts.Identifier) => UndefinedRead,
): boolean {
  return id.text === "undefined" && !locals.has("undefined") && undefinedReadOf(id) === "ambient";
}

/**
 * How a lane judges a `+`: whether it formats a number as a string (the
 * `number-to-string` capability), and which identifiers are destructured
 * leaves that read an array element (`patternLeafReadsElement`).
 */
export interface AdditiveLane {
  readonly numberToString: boolean;
  readonly leafReadsElement: (id: ts.Identifier) => boolean;
}

/**
 * Can `expr`'s value be read from an array slot without a bounds proof? Past
 * the end that value is `undefined`, but the checker types it as the element,
 * and the IR reads a number there as NaN (GC lanes) or 0 (linear) and a
 * boolean as `false`: no ToString of that scalar prints `undefined`. The IR
 * reads an element in two places, an element access and an array-pattern leaf
 * (`leafReadsElement`), and the value reaches `expr` unchanged through the
 * expressions that forward an operand's: parentheses, type assertions, a
 * conditional's arms, a comma's or an assignment's right side, and `&&`, `||`
 * and `??`. A local initialised from a read keeps it in a scalar slot, as
 * legacy's does, and loses the `undefined` there too.
 */
export function mayBeElementRead(expr: ts.Expression, leafReadsElement: (id: ts.Identifier) => boolean): boolean {
  const value = skipOuterExpressions(expr);
  const forwards = (operand: ts.Expression): boolean => mayBeElementRead(operand, leafReadsElement);
  if (ts.isElementAccessExpression(value)) return true;
  if (ts.isIdentifier(value)) return leafReadsElement(value);
  if (ts.isConditionalExpression(value)) return forwards(value.whenTrue) || forwards(value.whenFalse);
  if (!ts.isBinaryExpression(value)) return false;
  switch (value.operatorToken.kind) {
    case ts.SyntaxKind.CommaToken:
    case ts.SyntaxKind.EqualsToken:
      return forwards(value.right);
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return forwards(value.left) || forwards(value.right);
    default:
      return false;
  }
}

/** A literal `void 0`: the value `undefined`, whatever the scope binds. */
function isVoidZero(expr: ts.Expression): boolean {
  return ts.isVoidExpression(expr) && ts.isNumericLiteral(expr.expression) && Number(expr.expression.text) === 0;
}

/**
 * The other operand of that strict `undefined` compare. A value `void x` is
 * the NaN sentinel, which no representation test tells from a number (and its
 * static type is `undefined`, so the never-undefined fold cannot apply): it is
 * never lowered. Every other family is decided by the lowering's own dispatch
 * (tag test, externref probe, checker-proved fold).
 */
export function undefinedCompareOperandAdmissible(other: OperandFamily): boolean {
  return other !== "undefined";
}

function isConcretePrimitive(family: OperandFamily): boolean {
  return family === "number" || family === "boolean" || family === "string";
}

/** Strict equality compares different primitive types without coercion. */
export function disjointPrimitiveEquality(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  return isStrictEqualityOperator(op) && left !== right && isConcretePrimitive(left) && isConcretePrimitive(right);
}

/** The dynamic carrier boxes exactly these families (`boxConcreteToDynamic`). */
export function boxableIntoDynamic(family: OperandFamily): boolean {
  return isConcretePrimitive(family) || family === "dynamic";
}

/**
 * #2781 / #7066 — the `+` rule over `expr`'s operands, whose proofs are `left`
 * and `right`. An operand that produces the dynamic carrier takes the dynamic
 * `+` (judged by {@link binaryOperandsAdmissible} once lowered). Beside a
 * string, `+` concatenates the other side's ToString (ES2024 13.15.3;
 * ToPrimitive is the identity on a primitive): a string, a boolean, or a
 * number where the lane formats numbers, but no boolean or number that may be
 * an element read ({@link mayBeElementRead}); or a native static RegExp, whose
 * ToPrimitive is `RegExp.prototype.toString` (#7106 lever R3). Otherwise it is
 * the unboxed add of two operands that are each a number or (#8941) a boolean,
 * read with ToNumber. A boolean that may be an element read stays out here too:
 * where the element is missing, the sum is NaN.
 */
export function additiveOperandsProvable(
  expr: ts.BinaryExpression,
  left: AdditiveProof,
  right: AdditiveProof,
  lane: AdditiveLane,
): boolean {
  if (left === "dynamic" || right === "dynamic") return true;
  const present = (operand: ts.Expression): boolean => !mayBeElementRead(operand, lane.leafReadsElement);
  const concatenates = left === "string" || right === "string";
  const provable = (operand: ts.Expression, proof: AdditiveProof): boolean => {
    if (proof === "boolean") return present(operand);
    if (!concatenates) return proof === "number";
    return proof === "string" || proof === "regexp" || (proof === "number" && lane.numberToString && present(operand));
  };
  return provable(expr.left, left) && provable(expr.right, right);
}

/**
 * The `+` proof a proven family carries. An `int32` may be a boolean the
 * brand has not reached, so it proves nothing.
 */
function additiveProofOf(family: OperandFamily): AdditiveProof {
  return family === "number" ||
    family === "string" ||
    family === "boolean" ||
    family === "dynamic" ||
    family === "regexp"
    ? family
    : "unprovable";
}

/**
 * The family `expr` (a `+`) produces over its operands' families: the carrier
 * when either side is dynamic (the dynamic `+`); otherwise, where the `+` rule
 * admits the proofs the families carry, a string beside a string and else a
 * number.
 */
export function additiveResultFamily(
  expr: ts.BinaryExpression,
  left: OperandFamily,
  right: OperandFamily,
  lane: AdditiveLane,
): OperandFamily {
  if (left === "dynamic" || right === "dynamic") return "dynamic";
  if (!additiveOperandsProvable(expr, additiveProofOf(left), additiveProofOf(right), lane)) return "unknown";
  return left === "string" || right === "string" ? "string" : "number";
}

/**
 * (#7106) {@link additiveResultFamily}'s carrier rule on the AST: a `+` with an
 * operand that adds as the carrier, as from-ast or the selector judges one.
 */
export function isCarrierAddition(e: ts.Expression, addsAsCarrier: (operand: ts.Expression) => boolean): boolean {
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    (addsAsCarrier(e.left) || addsAsCarrier(e.right))
  );
}

/** The family `&&` / `||` produce: a boolean over two booleans, nothing a selector can name otherwise. */
export function logicalResultFamily(left: OperandFamily, right: OperandFamily): OperandFamily {
  return left === "boolean" && right === "boolean" ? "boolean" : "unknown";
}

/** The operators whose result is a boolean (the comparisons, `instanceof`, `in`). */
export function isComparisonResultOperator(op: ts.SyntaxKind): boolean {
  return (
    isRelationalOperator(op) ||
    isEqualityOperator(op) ||
    op === ts.SyntaxKind.InstanceOfKeyword ||
    op === ts.SyntaxKind.InKeyword
  );
}

export function isStrictEqualityOperator(op: ts.SyntaxKind): boolean {
  return op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
}

export function isEqualityOperator(op: ts.SyntaxKind): boolean {
  return (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.EqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken
  );
}

export function isRelationalOperator(op: ts.SyntaxKind): boolean {
  return (
    op === ts.SyntaxKind.LessThanToken ||
    op === ts.SyntaxKind.LessThanEqualsToken ||
    op === ts.SyntaxKind.GreaterThanToken ||
    op === ts.SyntaxKind.GreaterThanEqualsToken
  );
}

/** `- * / % **` — pure ToNumber operators (§13.6, §13.7, §13.8.2). */
export function isNumericArithmeticOperator(op: ts.SyntaxKind): boolean {
  return (
    op === ts.SyntaxKind.MinusToken ||
    op === ts.SyntaxKind.AsteriskToken ||
    op === ts.SyntaxKind.SlashToken ||
    op === ts.SyntaxKind.PercentToken ||
    op === ts.SyntaxKind.AsteriskAsteriskToken
  );
}

/**
 * The operators that read their operands through ToNumber (§13.6–§13.12): the
 * relationals, `- * / % **` and the bitwise operators. `+` and the equalities
 * observe the value itself.
 */
export function isNumericReaderOperator(op: ts.SyntaxKind): boolean {
  return isRelationalOperator(op) || isNumericArithmeticOperator(op) || isBitwiseOperator(op);
}

/** The `js.bit*` IrBinop of each bitwise operator token. */
export const JS_BITWISE_BINOPS = {
  [ts.SyntaxKind.AmpersandToken]: "js.bitand",
  [ts.SyntaxKind.BarToken]: "js.bitor",
  [ts.SyntaxKind.CaretToken]: "js.bitxor",
  [ts.SyntaxKind.LessThanLessThanToken]: "js.shl",
  [ts.SyntaxKind.GreaterThanGreaterThanToken]: "js.shr_s",
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: "js.shr_u",
} as const satisfies Partial<Record<ts.SyntaxKind, IrBinop>>;

/** The `js.bit*` IrBinop for a bitwise operator token, or null. */
export function jsBitwiseBinop(k: ts.SyntaxKind): IrBinop | null {
  return JS_BITWISE_BINOPS[k as keyof typeof JS_BITWISE_BINOPS] ?? null;
}

export function isBitwiseOperator(op: ts.SyntaxKind): boolean {
  return jsBitwiseBinop(op) !== null;
}

/**
 * The eagerly lowered binary operators `binaryOperandsAdmissible` judges: the
 * arithmetic, bitwise, relational and equality operators. `&&` `||` `??` `,`
 * `in` `instanceof` and the assignments have their own lowerings.
 */
export function isTypedBinaryOperator(op: ts.SyntaxKind): boolean {
  return (
    op === ts.SyntaxKind.PlusToken ||
    isNumericArithmeticOperator(op) ||
    isBitwiseOperator(op) ||
    isRelationalOperator(op) ||
    isEqualityOperator(op)
  );
}

/**
 * (#7525) The typed binary operators whose dynamic-operand lowering cannot take a BigInt: all but strict equality
 * run ToNumber, a Number addition or Number loose equality on the carrier (#7526).
 */
export function isBigIntUnsafeDynamicOperator(op: ts.SyntaxKind): boolean {
  return isTypedBinaryOperator(op) && !isStrictEqualityOperator(op);
}

/**
 * (#8349, #8377) The operators the Prepared lane implements over a BigInt operand: every binary one
 * {@link isBigIntUnsafeDynamicOperator} names and `**`, unary `-` and `~`, and `++` / `--`. Unary `+` is ToNumber,
 * which a BigInt has none of (#7526).
 */
export function isBigIntCarryingOperator(op: ts.SyntaxKind): boolean {
  return (
    isTypedBinaryOperator(op) ||
    op === ts.SyntaxKind.AsteriskAsteriskToken ||
    op === ts.SyntaxKind.TildeToken ||
    op === ts.SyntaxKind.PlusPlusToken ||
    op === ts.SyntaxKind.MinusMinusToken
  );
}

/** ToNumber(undefined) is the NaN sentinel and ToNumber(null) is +0: both read as an f64. */
function numberIfNullOrUndefined(family: OperandFamily): OperandFamily {
  return family === "undefined" || family === "nullish" ? "number" : family;
}

/**
 * (#7282) ToNumber(boolean) is 0 / 1. A numeric reader reads a boolean as an
 * f64 beside an operand it ToNumbers too: a number, the `null` / `undefined`
 * it reads as one, or the dynamic carrier (`undefined` is one on the native
 * lanes); `- * / % **` read a boolean pair as two f64s (bitwise and relational
 * operators take that pair as i32s). (#8941) `+` reads a boolean the same way,
 * except beside the carrier, which may be a string. from-ast's `lowerBinaryOperands`
 * converts each boolean operand, on the RAW lowered families (an f64
 * `undefined` sentinel, an f64 `null` +0), so this predicate normalizes them
 * itself rather than relying on the nullish / undefined arms below.
 */
export function booleanReadAsNumber(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  const adds = op === ts.SyntaxKind.PlusToken;
  if (!adds && !isNumericReaderOperator(op)) return false;
  if (left === "boolean" && right === "boolean") return adds || isNumericArithmeticOperator(op);
  const partnerIsNumeric = (family: OperandFamily) =>
    numberIfNullOrUndefined(family) === "number" || (family === "dynamic" && !adds);
  return (left === "boolean" && partnerIsNumeric(right)) || (right === "boolean" && partnerIsNumeric(left));
}

/**
 * (#7282) A numeric reader ToNumbers a boolean beside an operand that lowers to
 * the carrier: `undefined`, a dynamic, or one the selector cannot type (an
 * `any` module binding), which from-ast lowers as the carrier.
 */
export function booleanReadBesideCarrier(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  if (!isNumericReaderOperator(op)) return false;
  const carrier = (family: OperandFamily) => family === "undefined" || family === "dynamic" || family === "unknown";
  return (left === "boolean" && carrier(right)) || (right === "boolean" && carrier(left));
}

function isI32Carrier(family: OperandFamily): boolean {
  return family === "boolean" || family === "int32";
}

/**
 * from-ast's `lowerBinary` typing of an eagerly lowered operator over its two
 * LOWERED operand families (after the `+` proof of
 * {@link additiveOperandsProvable}, and after the operator-specific arms for a
 * `null` / `undefined` operand):
 * - a numeric reader ToNumbers a boolean beside a number, `null`, `undefined`
 *   or the carrier ({@link booleanReadAsNumber}), checked first;
 * - a `null` operand of a numeric reader is +0; `+` and the equalities have no
 *   `null` arm here (`tryFoldNullCompare` owns `== null`).
 * - a dynamic operand: equality and `+` box the other side (`tryLowerDynamicEq`,
 *   `IR_DYN_ADD_FN`); the numeric readers ToNumber it, so the other side must
 *   be the carrier or an f64 (`tryLowerDynamicRelational`,
 *   `lowerDynamicBinaryValues`).
 * - a string operand: `+` converts each side as its `+` proof names, so the
 *   `+` rule decides which sides it takes (#7066); the equalities and the
 *   relationals need a string on both sides.
 * - otherwise one carrier on both sides: `+ - * / % **` need f64; relational,
 *   equality and bitwise take f64 or i32.
 * - (#7106 lever B) else a numeric reader over primitives and the carrier
 *   boxes its boolean / string sides ({@link carrierNumericReaderOperands}).
 */
export function binaryOperandsAdmissible(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  if (booleanReadAsNumber(op, left, right)) return true;
  return typedOperandsAdmissible(op, left, right) || carrierNumericReaderOperands(op, left, right);
}

/**
 * (#7106 lever B) A numeric reader's pair over a string and a number, the
 * carrier, a boolean, `null` / `undefined` (read as numbers) or another string.
 * A boolean beside anything but a string is {@link booleanReadAsNumber}'s.
 * Where the typed arms refuse the pair, `lowerBinary` boxes each boolean /
 * string side into the dynamic carrier, which keeps its ToNumber and its type,
 * and the dynamic arm runs (`dyn.to_number`, or the carrier relationals, whose
 * IsLessThan compares two strings as strings).
 */
function carrierNumericReaderOperands(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  const read = (family: OperandFamily): boolean => boxableIntoDynamic(numberIfNullOrUndefined(family));
  return isNumericReaderOperator(op) && (left === "string" || right === "string") && read(left) && read(right);
}

/**
 * (#7106 lever B) The builder's side of {@link carrierNumericReaderOperands}:
 * the pair takes the boxing only where the typed arms refuse it, so a pair
 * they lower (two strings under a relational, two i32s) keeps its own arm.
 */
export function numericReaderOperandsBoxed(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  return !typedOperandsAdmissible(op, left, right) && carrierNumericReaderOperands(op, left, right);
}

/** The pairs `lowerBinary` lowers on the operands' own carriers (see {@link binaryOperandsAdmissible}). */
function typedOperandsAdmissible(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  if (left === "nullish" || right === "nullish") {
    if (!isNumericReaderOperator(op)) return false;
    return typedOperandsAdmissible(op, numberIfNullOrUndefined(left), numberIfNullOrUndefined(right));
  }
  if (left === "undefined" || right === "undefined") {
    // The NaN sentinel is ToNumber(undefined): exact for the numeric readers.
    // Equality observes the value, and is exact only against an f64 — neither
    // `undefined` nor NaN equals any number, loosely or strictly; against the
    // carrier, a string or another `void` it is not. `+` never is.
    const other = left === "undefined" ? right : left;
    if (op === ts.SyntaxKind.PlusToken || (isEqualityOperator(op) && other !== "number")) return false;
    return typedOperandsAdmissible(op, numberIfNullOrUndefined(left), numberIfNullOrUndefined(right));
  }
  if (left === "dynamic" || right === "dynamic") {
    const other = left === "dynamic" ? right : left;
    if (isEqualityOperator(op) || op === ts.SyntaxKind.PlusToken) return boxableIntoDynamic(other);
    return isNumericReaderOperator(op) && (other === "dynamic" || other === "number");
  }
  if (left === "string" || right === "string") {
    if (op === ts.SyntaxKind.PlusToken) return true;
    return left === right && (isEqualityOperator(op) || isRelationalOperator(op));
  }
  if (op === ts.SyntaxKind.PlusToken || isNumericArithmeticOperator(op)) {
    return left === "number" && right === "number";
  }
  if (isRelationalOperator(op) || isEqualityOperator(op) || isBitwiseOperator(op)) {
    return (left === "number" && right === "number") || (isI32Carrier(left) && isI32Carrier(right));
  }
  return false;
}

/**
 * (#7066) from-ast's two typing gates for `expr` over the operand families a
 * selector proved before lowering: for `+`, the `+` rule over the proofs those
 * families carry ({@link additiveOperandsProvable}); then
 * {@link binaryOperandsAdmissible}.
 */
export function provenBinaryOperandsAdmissible(
  expr: ts.BinaryExpression,
  left: OperandFamily,
  right: OperandFamily,
  lane: AdditiveLane,
): boolean {
  const op = expr.operatorToken.kind;
  if (
    op === ts.SyntaxKind.PlusToken &&
    !additiveOperandsProvable(expr, additiveProofOf(left), additiveProofOf(right), lane)
  ) {
    return false;
  }
  return binaryOperandsAdmissible(op, left, right);
}

/**
 * (#7136) The selector's {@link binaryOperandsAdmissible} for an operator with
 * a native-i32 class-field operand (`v: i32`, #323). That field is an i32
 * slot, an `int32` operand rather than the `number` its checker type says, so
 * an operator `lowerBinary` cannot lower (`c.v + 1`) is refused before claim.
 */
export function nativeI32OperandsAdmissible(
  expr: ts.BinaryExpression,
  evidence:
    | {
        readonly isNativeI32SlotRead?: (operand: ts.Expression) => boolean;
        readonly classifyPrimitiveExpression?: (operand: ts.Expression) => string | undefined;
      }
    | undefined,
): boolean {
  const op = expr.operatorToken.kind;
  const isNativeI32 = evidence?.isNativeI32SlotRead;
  if (!isNativeI32 || !isTypedBinaryOperator(op) || (!isNativeI32(expr.left) && !isNativeI32(expr.right))) return true;
  const family = (operand: ts.Expression): OperandFamily =>
    isNativeI32(operand)
      ? "int32"
      : evidence.classifyPrimitiveExpression?.(operand) === "number"
        ? "number"
        : "unknown";
  return binaryOperandsAdmissible(op, family(expr.left), family(expr.right));
}

/** The effect-free nullish operands whose values are known before lowering. */
export function nullishLiteralFamily(
  operand: ts.Expression,
  isGlobalUndefined: (identifier: ts.Identifier) => boolean,
): "nullish" | "undefined" | undefined {
  const value = skipOuterExpressions(operand);
  if (value.kind === ts.SyntaxKind.NullKeyword) return "nullish";
  return isUndefinedCompareOperand(value, (_, id) => !isGlobalUndefined(id)) ? "undefined" : undefined;
}

/** A known nullish comparison must still evaluate an object literal's initializers. */
export function planNullishEquality(
  expr: ts.BinaryExpression,
  isGlobalUndefined: (identifier: ts.Identifier) => boolean,
): { result: boolean; evaluate?: ts.ObjectLiteralExpression } | undefined {
  const op = expr.operatorToken.kind;
  if (!isEqualityOperator(op)) return undefined;
  const left = nullishLiteralFamily(expr.left, isGlobalUndefined);
  const right = nullishLiteralFamily(expr.right, isGlobalUndefined);
  if (left === undefined && right === undefined) return undefined;
  const positive = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken;
  if (left !== undefined && right !== undefined)
    return { result: positive === (left === right || !isStrictEqualityOperator(op)) };
  const other = skipOuterExpressions(left === undefined ? expr.left : expr.right);
  if (ts.isObjectLiteralExpression(other)) return { result: !positive, evaluate: other };
  return isPrimitiveLiteral(other) ? { result: !positive } : undefined;
}

/** The operand an equality compares with a direct `null` literal (`null === null`: none to type). */
export function nullComparedOperand(expr: ts.BinaryExpression): ts.Expression | null {
  if (!isEqualityOperator(expr.operatorToken.kind)) return null;
  const leftNull = expr.left.kind === ts.SyntaxKind.NullKeyword;
  const rightNull = expr.right.kind === ts.SyntaxKind.NullKeyword;
  if (leftNull === rightNull) return null;
  return leftNull ? expr.right : expr.left;
}

/**
 * `tryFoldNullCompare`: an equality against the `null` literal is lowered for
 * a dynamic or externref operand only when STRICT (one tag / `ref.is_null`
 * test — loose equality also matches `undefined`), and constant-folded for a
 * representation that can never hold `null` (f64, i32, vecs, non-null refs;
 * `undefined` strictly only).
 * A string, a nullable struct reference or a class / object value may be
 * `null` at runtime and has no fold.
 */
export function nullComparisonFolds(op: ts.SyntaxKind, other: OperandFamily): boolean {
  // `undefined` is never `null` strictly; loosely it IS (`void 0 == null`),
  // which no constant fold of the NaN sentinel says.
  if (other === "dynamic" || other === "externref" || other === "undefined") return isStrictEqualityOperator(op);
  return (
    other === "number" ||
    other === "boolean" ||
    other === "int32" ||
    other === "vec<number>" ||
    other === "vec<other>" ||
    other === "ref" ||
    other === "other"
  );
}

/** The representations that can carry `null` (an externref, a `ref_null` reference). */
function isNullCarrier(family: OperandFamily): boolean {
  return family === "externref" || family === "nullable-ref";
}

/**
 * `lowerNullish`: `??` tests its left side with `ref.is_null`, so only a null
 * carrier has a lowering (the right side must then lower to the same type).
 */
export function nullishLeftAdmissible(left: OperandFamily): boolean {
  return isNullCarrier(left);
}

/** (#8384) A left side of `??` that is its value whatever the right side: a number or a Boolean is never nullish. */
export function nullishLeftDecides(left: OperandFamily): boolean {
  return left === "number" || left === "boolean" || left === "int32";
}

/**
 * A bare `null` value lowers only into a consumer whose type is a null carrier
 * (`lowerExpr`'s `null` arm): IR Phase 1 has no nullable union, so `null` in
 * an f64 / i32 / dynamic position has no representation. A discarded
 * expression and a `throw` operand are lowered under an externref hint; an
 * equality against `null` is folded and never lowers the literal.
 */
export function nullValueAdmissible(consumer: OperandFamily): boolean {
  return isNullCarrier(consumer);
}

/** (#7375) Does the lane read a boolean / string compound RHS with ToNumber? Its `native-dynamic-to-number`. */
export function laneReadsToNumber(
  supports: ((capability: "native-dynamic-to-number") => boolean) | undefined,
): boolean {
  return supports?.("native-dynamic-to-number") === true;
}

/**
 * (#7375) A numeric compound reads a boolean or string right-hand side with ToNumber, as the binary form reads it
 * (`numericReaderOperandToF64`). Not `+=`: a string concatenates.
 */
export function compoundRhsReadsToNumber(op: ts.SyntaxKind, value: OperandFamily): boolean {
  return op !== ts.SyntaxKind.PlusEqualsToken && (value === "boolean" || value === "string");
}

/**
 * `lowerCompoundAssignment` for an identifier slot (an i32-promoted counter has
 * its own lowering): `+=` concatenates into a string slot only with a string
 * value (string-evidence then also requires an encoding), and is the dynamic
 * `+` into a dynamic slot with a boxable value; every numeric compound is
 * number arithmetic on an f64 or dynamic slot. Dynamic operands use ToNumber;
 * a value `void x` already supplies its numeric NaN. `dynamicToNumber` is the
 * lane's `native-dynamic-to-number` capability, under which (#7375) a boolean
 * or string right-hand side of a numeric compound is read with ToNumber, and
 * (#8378) a dynamic one beside a number slot.
 */
export function compoundWriteAdmissible(
  op: ts.SyntaxKind,
  slot: OperandFamily,
  value: OperandFamily,
  dynamicToNumber: boolean,
): boolean {
  if (op === ts.SyntaxKind.PlusEqualsToken) {
    if (slot === "string") return value === "string";
    if (slot === "dynamic") return boxableIntoDynamic(value);
  }
  if (!isNumberCompoundAssignOperator(op)) return false;
  // ToNumber(undefined) is the NaN sentinel the number arithmetic reads.
  const isNumeric = value === "number" || value === "undefined";
  // Dynamic numeric compounds use the same ToNumber path as binary arithmetic.
  if (slot === "dynamic")
    return isNumeric || value === "dynamic" || (dynamicToNumber && compoundRhsReadsToNumber(op, value));
  // (#8378) A slot stays a Number beside a dynamic value: every operator but `+=` answers a Number there, or throws.
  // (#8941) Beside a boolean `+=` does too.
  const readsToNumber =
    value === "boolean" ||
    compoundRhsReadsToNumber(op, value) ||
    (value === "dynamic" && op !== ts.SyntaxKind.PlusEqualsToken);
  return slot === "number" && (isNumeric || (dynamicToNumber && readsToNumber));
}

/**
 * (#5163, #7183) The numeric compound assignments and the binary operator each
 * applies: `x op= v` is `x = x op v`, lowered by from-ast's `emitNumberBinary`
 * like the binary form. The selector's compound-statement arms admit exactly
 * these keys, so an operator outside the table is refused at selection instead
 * of demoting at build.
 */
const NUMBER_COMPOUND_BINARY_OPERATORS = {
  [ts.SyntaxKind.PlusEqualsToken]: ts.SyntaxKind.PlusToken,
  [ts.SyntaxKind.MinusEqualsToken]: ts.SyntaxKind.MinusToken,
  [ts.SyntaxKind.AsteriskEqualsToken]: ts.SyntaxKind.AsteriskToken,
  [ts.SyntaxKind.SlashEqualsToken]: ts.SyntaxKind.SlashToken,
  [ts.SyntaxKind.PercentEqualsToken]: ts.SyntaxKind.PercentToken,
  [ts.SyntaxKind.AsteriskAsteriskEqualsToken]: ts.SyntaxKind.AsteriskAsteriskToken,
  [ts.SyntaxKind.AmpersandEqualsToken]: ts.SyntaxKind.AmpersandToken,
  [ts.SyntaxKind.BarEqualsToken]: ts.SyntaxKind.BarToken,
  [ts.SyntaxKind.CaretEqualsToken]: ts.SyntaxKind.CaretToken,
  [ts.SyntaxKind.LessThanLessThanEqualsToken]: ts.SyntaxKind.LessThanLessThanToken,
  [ts.SyntaxKind.GreaterThanGreaterThanEqualsToken]: ts.SyntaxKind.GreaterThanGreaterThanToken,
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken]: ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
} as const;

/** The binary operators on two number operands (`+ - * / % ** & | ^ << >> >>>`). */
export type NumberBinaryOperator =
  (typeof NUMBER_COMPOUND_BINARY_OPERATORS)[keyof typeof NUMBER_COMPOUND_BINARY_OPERATORS];

const NUMBER_BINARY_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set(Object.values(NUMBER_COMPOUND_BINARY_OPERATORS));

export function isNumberBinaryOperator(op: ts.SyntaxKind): op is NumberBinaryOperator {
  return NUMBER_BINARY_OPERATORS.has(op);
}

/**
 * (#7106) The number operators that ToNumeric each operand in turn — every one
 * but `+`, which takes both ToPrimitives first (§13.15.3).
 */
export function isToNumericOperator(op: ts.SyntaxKind): op is NumberBinaryOperator {
  return op !== ts.SyntaxKind.PlusToken && isNumberBinaryOperator(op);
}

/** (#8378) `-v`, `~v`, `++v` and `--v` answer the numeric type of the operand; `!v` is a Boolean and `+v` a Number. */
export function isToNumericPrefixOperator(op: ts.PrefixUnaryOperator): boolean {
  return op !== ts.SyntaxKind.ExclamationToken && op !== ts.SyntaxKind.PlusToken;
}

/** The operators that answer the numeric type of their operands, a Number or a BigInt, also as an assignment. */
export function isToNumericOperation(node: ts.Expression): boolean {
  if (ts.isBinaryExpression(node)) return isToNumericOperator(appliedOperator(node.operatorToken.kind));
  return (
    ts.isPostfixUnaryExpression(node) || (ts.isPrefixUnaryExpression(node) && isToNumericPrefixOperator(node.operator))
  );
}

/**
 * (#7106) A comparison with a fresh primitive wrapper that observes the
 * wrapper's identity, not its ToPrimitive: strict equality, or loose equality
 * between two wrappers. Selection refuses it; the builder never sees one.
 */
export function wrapperComparisonIsIdentity(op: ts.SyntaxKind, leftWrapper: boolean, rightWrapper: boolean): boolean {
  return isStrictEqualityOperator(op) || (isEqualityOperator(op) && leftWrapper && rightWrapper);
}

/** The binary operator a numeric compound assignment applies, or `undefined`. */
export function numberCompoundBinaryOperator(op: ts.SyntaxKind): NumberBinaryOperator | undefined {
  return NUMBER_COMPOUND_BINARY_OPERATORS[op as keyof typeof NUMBER_COMPOUND_BINARY_OPERATORS];
}

/** The operator that `op` applies to its operands: that of a numeric compound assignment, or itself. */
export const appliedOperator = (op: ts.SyntaxKind): ts.SyntaxKind => numberCompoundBinaryOperator(op) ?? op;

export function isNumberCompoundAssignOperator(op: ts.SyntaxKind): boolean {
  return numberCompoundBinaryOperator(op) !== undefined;
}

/** The binary operator a member compound applies: `op=`'s own, and `+` / `-` for `++` / `--` (a step of 1). */
export function compoundStepOperator(token: ts.SyntaxKind): NumberBinaryOperator {
  return (
    numberCompoundBinaryOperator(token) ??
    (token === ts.SyntaxKind.PlusPlusToken ? ts.SyntaxKind.PlusToken : ts.SyntaxKind.MinusToken)
  );
}

/** `lowerIncrementDecrement`: `++` / `--` lower on an f64 or a dynamic slot. */
export function incrementSlotAdmissible(slot: OperandFamily): boolean {
  return slot === "number" || slot === "dynamic";
}

/**
 * `lowerIdentifierAssignment` (`x = v` into a slot). `representation-refined`
 * means the families agree but the write still needs representation identity
 * (`irTypeAssignable`: a vec's element type and nullability, a class / object
 * shape, …) that no family carries — the selector cannot prove it and refuses.
 * A `void x` value is inadmissible into every slot: its NaN sentinel would be
 * stored where `undefined` was written (`irTypeAssignable` sees two f64s).
 */
export type SlotWriteVerdict = "admissible" | "representation-refined" | "inadmissible";

export function slotWriteVerdict(slot: OperandFamily, value: OperandFamily): SlotWriteVerdict {
  if (slot === "unknown" || value === "unknown") return "inadmissible";
  if (slot === "dynamic") return boxableIntoDynamic(value) ? "admissible" : "inadmissible";
  // One i32 carrier with and without a boolean proof, or a non-null reference
  // into its nullable slot: the representation decides.
  if ((isI32Carrier(slot) && isI32Carrier(value) && slot !== value) || (slot === "nullable-ref" && value === "ref")) {
    return "representation-refined";
  }
  if (slot !== value) return "inadmissible";
  return slot === "number" || slot === "boolean" || slot === "string" || slot === "vec<number>"
    ? "admissible"
    : "representation-refined";
}

/**
 * (#7113) The family of a conditional arm the dynamic join (`m ? m : ''`)
 * takes as written, read syntactically by the selector and by from-ast alike:
 * a primitive literal (`number` / `string` / `boolean`), `null` (`nullish`) or
 * a value `void x` (`undefined`). (#7354 L0b) `typed` answers an arm the syntax
 * does not decide. `null` = not such an arm (the other arm must then be the
 * dynamic one, or the conditional is not the join).
 */
export function conditionalJoinArmFamily(
  arm: ts.Expression,
  typed?: (arm: ts.Expression) => OperandFamily | null,
): OperandFamily | null {
  let e = arm;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return "string";
  if (ts.isNumericLiteral(e)) return "number";
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return "boolean";
  if (e.kind === ts.SyntaxKind.NullKeyword) return "nullish";
  if (ts.isVoidExpression(e)) return "undefined";
  return typed?.(e) ?? null;
}

/**
 * (#7113) The family a conditional VALUE joins its two arms on. Equal
 * families join as themselves. A dynamic arm joins a boxable arm
 * ({@link boxableIntoDynamic}) on the carrier: from-ast boxes the concrete arm
 * inside its own branch. A value `void x` arm joins the carrier too — but as
 * the carrier's real `undefined` (`dyn.undefined`), never as its f64 NaN
 * sentinel, which would be observed as a number. Anything else has no join.
 */
export function conditionalJoinFamily(whenTrue: OperandFamily, whenFalse: OperandFamily): OperandFamily {
  if (whenTrue === whenFalse) return whenTrue;
  if (whenTrue !== "dynamic" && whenFalse !== "dynamic") return "unknown";
  const other = whenTrue === "dynamic" ? whenFalse : whenTrue;
  return boxableIntoDynamic(other) || other === "undefined" ? "dynamic" : "unknown";
}

/**
 * (#7113) `lowerThrowStatement`: a thrown value is coerced to externref, which
 * every reference-shaped family has (a class / object instance, an externref,
 * the carrier, a string). An f64 or i32 value — a number, a boolean, a value
 * `void x` — has no box there ("throw val not in slice 9"); the
 * number-boundary projection, where a lane configures it, is the lowering's
 * own earlier arm, which (#8266) boxes a number and a Boolean. An `unknown`
 * family is refused like every other predicate.
 */
export function throwOperandAdmissible(family: OperandFamily): boolean {
  return (
    family !== "number" && family !== "boolean" && family !== "int32" && family !== "undefined" && family !== "unknown"
  );
}

/**
 * (#7113, #7193) `in` on a carrier receiver calls dynamic-runtime helpers a
 * prepared component (a planned member closure inside `<module-init>`) must
 * bind by Program ABI identity; a lane without `prepared-dynamic-helper-abi`
 * withdraws it after the claim, so the selector refuses it there instead.
 */
export function carrierInReceiver(receiver: OperandFamily): boolean {
  return receiver === "dynamic";
}

/**
 * (#7113, #7193) A loose `==` / `!=` with a carrier operand (an `undefined` /
 * `null` operand has its own fold). The carrier helpers miscompile an object
 * operand, so a lane without `native-dynamic-loose-equality` refuses it.
 */
export function carrierLooseOperator(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  const loose = op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
  return loose && (left === "dynamic" || right === "dynamic");
}

/**
 * (#7113, #7177) A member READ on the boxed-any carrier (`r.length`, `r[i]`,
 * `r.x`; `property` is `null` for an element read). An element read never
 * throws on a `null` / `undefined` receiver (`m[k]` with `m === null` answers
 * a value), and WASI's dynamic read has no string or vec receiver arm, so its
 * `.length` / `[i]` answer `undefined`. A named OWN property other than
 * `length` reads correctly on every lane; an inherited one (`r.push`,
 * `r.charAt`, `r.constructor`) answers `undefined` on every lane — the same
 * wrong value legacy gives, so it is not refused here (#7177).
 * `nativeMemberRead` is the lane's `native-dynamic-member-read` capability.
 */
export function carrierMemberReadAdmissible(
  receiver: OperandFamily,
  property: string | null,
  nativeMemberRead: boolean,
): boolean {
  if (receiver !== "dynamic") return true;
  if (property === null) return false;
  return nativeMemberRead || property !== "length";
}

/**
 * (#7113, #7178) A loose `==` / `!=` with a carrier operand, on a lane that
 * admits one at all: the carrier helper ToPrimitives an object / array by an
 * illegal cast and traps (`r == 1` with `r = [1, 2]`); only a string other
 * side takes the string arm.
 */
export function carrierLooseEqualityAdmissible(op: ts.SyntaxKind, left: OperandFamily, right: OperandFamily): boolean {
  if (op !== ts.SyntaxKind.EqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsToken) return true;
  if (left !== "dynamic" && right !== "dynamic") return true;
  return (left === "dynamic" ? right : left) === "string";
}

/**
 * (#7113, #7177) A method call `v.m(…)` on the boxed-any carrier: the IR's
 * generic dynamic method call answers a value when `v` is `null` / `undefined`
 * or has no callable `m`, where JS throws a TypeError (`m.g()` on `null` or on
 * an array, standalone and WASI alike). A call `wrapped` by the #7119
 * brand-dispatch wrapper performs the [[Get]] and throws that TypeError itself.
 */
export function carrierMethodCallAdmissible(receiver: OperandFamily, wrapped: boolean): boolean {
  return wrapped || receiver !== "dynamic";
}

/**
 * (#7113) `String(v)` over the carrier calls a dynamic-runtime helper that a
 * prepared component binds by Program ABI identity, like
 * {@link carrierInReceiver} (`prepared-dynamic-helper-abi`): a lane
 * without it withdraws at preparation (`late-preparation-unsupported`).
 */
export function carrierHelperCall(callee: string, argument: OperandFamily): boolean {
  return callee === "String" && argument === "dynamic";
}

/**
 * (#7113) A property or element store `recv.p = v` / `recv[i] = v`: from-ast
 * has no store on the boxed-any carrier (`lowerPropertyAssignment` ends in
 * "property assignment on dynamic is not in slice 4", `lowerElementStore`
 * demotes every non-vec receiver), and an element store into a `vec<f64>`
 * takes only a value that coerces to f64 (an f64, an i32) — a string, the
 * carrier or a reference is `element-store-unsupported`. Stores into other
 * receivers keep their own lowerings and are not judged here.
 */
export function storeAdmissible(receiver: OperandFamily, value: OperandFamily, element: boolean): boolean {
  if (receiver === "dynamic") return false;
  if (!element || receiver !== "vec<number>") return true;
  return value === "number" || value === "int32";
}

/**
 * (#7113) `lowerSwitch` needs an f64 / i32 discriminant (or a string one it
 * dispatches by index): the boxed-any carrier is "switch disc must lower to
 * i32/f64". Other discriminants keep their own checks.
 */
export function switchDiscriminantAdmissible(discriminant: OperandFamily): boolean {
  return discriminant !== "dynamic";
}

/**
 * (#7113) An argument of a call THROUGH the boxed-any carrier (a dynamic
 * parameter called as a function, a method of a carrier value): every
 * argument crosses into the carrier's any-typed parameter list, where a vec
 * has no representation ("array literal flows into a widening/heterogeneous
 * sink"), and nor does a bare `null`: the IR has no dynamic `null` value
 * (#7287 review B3). Other families keep their existing argument lowering.
 */
export function dynamicCallArgumentAdmissible(argument: OperandFamily): boolean {
  return argument !== "vec<number>" && argument !== "vec<other>" && argument !== "nullish";
}
