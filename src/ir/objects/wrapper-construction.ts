// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7340 — `new String(x)` / `new Number(x)` / `new Boolean(x)`: the one
 * recognizer, the one table and the one lowering of an ambient primitive-wrapper
 * construction, for the selector and from-ast alike.
 *
 * A construction is admitted in two positions ({@link wrapperConsumer}):
 *   - as the operand of a ToPrimitive operator (#4208 S4, #7106): the result
 *     stays `extern:Object` and the operator converts it ({@link emitToPrimitive});
 *   - as the whole value stored into a script `var` on the dynamic module home
 *     (#7340 S1): the result is boxed onto the dynamic carrier, as #7280 boxes
 *     the open `$Object` of `var o = {}`, and every later use reads it through
 *     the dynamic arms. The selector proves the target and the uses
 *     ({@link wrapperStoreRefusal}); from-ast boxes because the position says so.
 *
 * Both sides ask the same syntactic questions here, so they cannot disagree on
 * which construction is which position.
 */

import { assignedIdentifier, outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { OperandFamily } from "../analysis/operand-admissibility.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { IrInvariantError } from "../outcomes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { carrierStringFamily, lowerPrimitiveToString } from "../strings/primitive-to-string.js";

/** One constructor: its name and the primitive family it wraps. */
export interface WrapperRow {
  readonly name: "String" | "Number" | "Boolean";
  readonly family: "string" | "number" | "boolean";
}

const ROWS: readonly WrapperRow[] = [
  { name: "String", family: "string" },
  { name: "Number", family: "number" },
  { name: "Boolean", family: "boolean" },
];

/**
 * (#7340 S2) The argument families a row converts to its own: ToString of a number or a boolean
 * (§7.1.17), ToNumber of a string (§7.1.4). `Number(boolean)` and `Boolean(<other family>)` are sound
 * too but left out: no blocked ES5 file constructs them, and each needs a conversion lowering of its own.
 */
const CONVERTED_FAMILIES: Readonly<Record<WrapperRow["family"], readonly OperandFamily[]>> = {
  string: ["number", "boolean"],
  number: ["string"],
  boolean: [],
};

/** An ambient wrapper construction; (#7341 S2) `new Object(v)` with an argument is one too. */
export interface WrapperConstruction {
  readonly expr: ts.NewExpression;
  /** The constructor's row; `undefined` for `Object`, whose argument's family picks it ({@link constructedRow}). */
  readonly row: WrapperRow | undefined;
  /** `undefined` when the arity is not one or the argument is a spread. */
  readonly argument: ts.Expression | undefined;
}

/** The binding facts each side answers the realm question with. */
export interface WrapperAmbience {
  readonly isAmbient: (node: ts.Identifier) => boolean;
  /** `String` has its own predicate (`isAmbientStringBinding`). */
  readonly isAmbientString: (node: ts.Identifier) => boolean;
}

/** The row `callee` names when it is the ambient constructor (a call, `instanceof` or `new` callee). */
export function ambientWrapperRow(callee: ts.Identifier, ambience: WrapperAmbience): WrapperRow | undefined {
  const row = ROWS.find((candidate) => candidate.name === callee.text);
  if (row === undefined) return undefined;
  const ambient = row.name === "String" ? ambience.isAmbientString(callee) : ambience.isAmbient(callee);
  return ambient ? row : undefined;
}

/** `expression`, parentheses peeled, as an ambient wrapper construction. */
export function wrapperConstruction(
  expression: ts.Expression,
  ambience: WrapperAmbience,
): WrapperConstruction | undefined {
  let expr = expression;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isNewExpression(expr) || !ts.isIdentifier(expr.expression)) return undefined;
  const args = expr.arguments ?? [];
  // `new Object()` is the empty object (#7341 S1); with an argument it is ToObject's wrapper.
  const toObject = expr.expression.text === "Object" && args.length > 0 && ambience.isAmbient(expr.expression);
  const row = ambientWrapperRow(expr.expression, ambience);
  if (row === undefined && !toObject) return undefined;
  const single = args.length === 1 && !ts.isSpreadElement(args[0]!) ? args[0] : undefined;
  return { expr, row, argument: single };
}

/**
 * (#7340 S2, #7341 S2) The row a stored construction builds, or `undefined` to refuse it: no argument
 * (the row's own empty value), or one argument of the row's family or of a family the row converts
 * ({@link CONVERTED_FAMILIES}). For `new Object(v)` the argument's primitive family picks the row
 * (ToObject, §9.9). `null`, `undefined` and an object are refused: the IR has no dynamic `null`, and an
 * object's ToPrimitive would run user code.
 */
export function constructedRow(
  construction: WrapperConstruction,
  familyOf: (argument: ts.Expression) => OperandFamily,
): WrapperRow | undefined {
  if ((construction.expr.arguments ?? []).length === 0) return construction.row;
  if (construction.argument === undefined) return undefined;
  const family = familyOf(construction.argument);
  const row = construction.row ?? ROWS.find((candidate) => candidate.family === family);
  return row && (row.family === family || CONVERTED_FAMILIES[row.family].includes(family)) ? row : undefined;
}

/** The IR hint the argument is lowered under: its row's own representation. */
export function wrapperArgumentHint(row: WrapperRow): IrType {
  if (row.family === "number") return irVal({ kind: "f64" });
  if (row.family === "boolean") return irVal({ kind: "i32", boolean: true });
  return { kind: "string" };
}

/**
 * Where the construction's value goes: the whole initializer of, or the right
 * side of a plain `=` to, an identifier (`store`, with that identifier); any
 * other position is a ToPrimitive operand's (`operand`), the only other one
 * the selector admits.
 */
export type WrapperConsumer = { readonly kind: "store"; readonly target: ts.Identifier } | { readonly kind: "operand" };

export function wrapperConsumer(expr: ts.NewExpression): WrapperConsumer {
  const node = outermostParenthesized(expr);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return { kind: "store", target: parent.name };
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const target = assignedIdentifier(parent);
    if (target) return { kind: "store", target };
  }
  return { kind: "operand" };
}

/**
 * `new <row>(admitted)` through the row's native constructor; the result is `extern:Object`. `admitted`
 * is the lowered argument, of a family {@link constructedRow} admits and converted here; `undefined`
 * builds the row's empty value.
 */
export function emitWrapperConstruction(
  builder: IrFunctionBuilder,
  row: WrapperRow,
  admitted: IrValueId | undefined,
): IrValueId {
  const argument = rowPrimitive(builder, row, admitted);
  const native =
    row.family === "boolean"
      ? builder.emitUnary("f64.convert_i32_s", argument, irVal({ kind: "f64" }))
      : row.family === "string"
        ? builder.emitCoerceToExternref(argument)
        : argument;
  const value = builder.emitCall(irRuntimeFuncRef(`__new_${row.name}`), [native], {
    kind: "extern",
    className: "Object",
  });
  if (value === null) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new IrInvariantError(
      "unknown-function-ref",
      "build",
      `ir/wrapper-construction: __new_${row.name} produced no value`,
    );
  }
  return value;
}

/** The row's own primitive: `""`, `+0` or `false` for no argument; else the argument, converted. */
function rowPrimitive(builder: IrFunctionBuilder, row: WrapperRow, argument: IrValueId | undefined): IrValueId {
  if (argument === undefined) {
    if (row.family === "string") return builder.emitStringConst("");
    if (row.family === "number") return builder.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }));
    return builder.emitConst({ kind: "bool", value: false }, irBool());
  }
  const type = builder.typeOf(argument);
  if (row.family === "string" && type.kind !== "string") {
    const string = lowerPrimitiveToString(builder, argument, carrierStringFamily(type));
    // invariant: the selector admits only a number or a boolean here (`constructedRow`), and from-ast checks it.
    if (string === null) {
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        "ir/wrapper-construction: no ToString for the String argument",
      );
    }
    return string;
  }
  if (row.family === "number" && type.kind === "string") {
    return builder.emitDynToNumber(builder.emitBox(argument, irDynamic(JS_TAG_IDS.String)));
  }
  return argument;
}

/** A store-position construction's value: the wrapper on the dynamic carrier, untagged. */
export function boxWrapper(builder: IrFunctionBuilder, wrapper: IrValueId): IrValueId {
  return builder.emitBox(builder.emitCoerceToExternref(wrapper), irDynamic());
}

/**
 * The canonical `__to_primitive(value, hint)` call, as an externref. `default`
 * passes the null hint; `number` the string `"number"`.
 */
export function emitToPrimitive(builder: IrFunctionBuilder, value: IrValueId, hint: "default" | "number"): IrValueId {
  const externref = irVal({ kind: "externref" });
  const hintValue =
    hint === "default"
      ? builder.emitConst({ kind: "null", ty: externref }, externref)
      : builder.emitCoerceToExternref(builder.emitStringConst("number"));
  const primitive = builder.emitCall(irRuntimeFuncRef("__to_primitive"), [value, hintValue], externref);
  if (primitive === null) {
    // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
    throw new IrInvariantError(
      "unknown-function-ref",
      "build",
      "ir/wrapper-construction: __to_primitive produced no value",
    );
  }
  return primitive;
}
