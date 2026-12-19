// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irTypeIsBoolean } from "../core/types.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { demoteToLegacy, IrUnsupportedError } from "../outcomes.js";
import type { IrPrimitiveExpressionFamily } from "../modules/module-bindings.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { IN_HAS_PROPERTY, IR_DYNAMIC_IN } from "../../shared/contracts/in-operator-helper.js";

/** Preserve the source brand at the native property-key boundary. */
function boxNativeInKey(
  builder: IrFunctionBuilder,
  value: IrValueId,
  family: IrPrimitiveExpressionFamily | undefined,
): IrValueId {
  const type = builder.typeOf(value);
  if (type.kind === "dynamic" || type.kind === "extern" || type.kind === "callable") return value;
  if (type.kind === "string") return builder.emitBox(value, irDynamic(JS_TAG_IDS.String));
  if (type.kind === "closure") return builder.emitCallablePack(value, type.signature);
  const val = asVal(type);
  if (irTypeIsBoolean(type) || (val?.kind === "i32" && family === "boolean")) {
    return builder.emitBox(value, irDynamic(JS_TAG_IDS.Boolean));
  }
  if (
    val?.kind === "f64" ||
    (val?.kind === "i32" && family === "number" && type.kind === "val" && type.signed !== false)
  ) {
    return builder.emitBox(value, irDynamic(JS_TAG_IDS.NumberF64));
  }
  if (
    type.kind === "object" ||
    type.kind === "class" ||
    type.kind === "vec" ||
    val?.kind === "externref" ||
    val?.kind === "ref" ||
    val?.kind === "ref_null" ||
    val?.kind === "eqref" ||
    val?.kind === "anyref"
  )
    return builder.emitCoerceToExternref(value);
  throw new IrUnsupportedError(
    "operand-coercion-unsupported",
    "build",
    "native in key has no certified boxing carrier",
  );
}

/** §13.10.1: validate the evaluated RHS before observable ToPropertyKey. */
function lowerNativeIn(builder: IrFunctionBuilder, key: IrValueId, receiver: IrValueId): IrValueId {
  const object = builder.emitTagTest(receiver, JS_TAG_IDS.Object);
  const callable = builder.emitTagTest(receiver, JS_TAG_IDS.Function);
  const valid = builder.emitBinary("i32.or", object, callable, irBool());
  const invalid = builder.emitUnary("i32.eqz", valid, irBool());
  emitThrowTypeErrorIf(builder, invalid, "Cannot use 'in' operator to search for property in a non-object");
  const propertyKey = builder.emitCall(irRuntimeFuncRef("__to_property_key"), [key], irDynamic());
  if (propertyKey === null) throw new Error("ToPropertyKey returned no value for native in");
  // HasProperty through the `in`-only helper: it also answers the implicit
  // %Object.prototype% terminal's names, which `__extern_has` (shared with
  // ToPrimitive and descriptor reads) must not (#7304).
  const result = builder.emitCall(irRuntimeFuncRef(IN_HAS_PROPERTY), [receiver, propertyKey], irBool());
  if (result === null) throw new Error("HasProperty returned no value for native in");
  return result;
}

/** The dynamic receiver slice with the pre-existing host and standalone runtime calls. */
export function lowerRuntimeIn(
  builder: IrFunctionBuilder,
  expr: ts.BinaryExpression,
  lane: {
    readonly nativeKey: boolean;
    readonly funcName: string;
    lower(operand: ts.Expression, hint: IrType): IrValueId;
    coerceKey(value: IrValueId): IrValueId;
    familyOf(operand: ts.Expression): IrPrimitiveExpressionFamily | undefined;
  },
): IrValueId {
  const rawKey = lane.lower(expr.left, irVal({ kind: "externref" }));
  const key =
    builder.typeOf(rawKey).kind === "dynamic"
      ? rawKey
      : lane.nativeKey
        ? boxNativeInKey(builder, rawKey, lane.familyOf(expr.left))
        : lane.coerceKey(rawKey);
  const receiver = lane.lower(expr.right, irDynamic());
  if (builder.typeOf(receiver).kind !== "dynamic")
    demoteToLegacy(
      "operand-coercion-unsupported",
      `ir/from-ast: \`in\` receiver lost its dynamic carrier in ${lane.funcName}`,
    );
  if (lane.nativeKey) return lowerNativeIn(builder, key, receiver);
  const result = builder.emitCall(irRuntimeFuncRef("__extern_has"), [receiver, key], irBool());
  if (result === null) throw new Error(`ir/from-ast: __extern_has produced no result in ${lane.funcName}`);
  return result;
}

/** Evaluate left then right, leaving validation and property-key conversion to the Prepared realm. */
export function lowerPreparedIn(
  builder: IrFunctionBuilder,
  expr: ts.BinaryExpression,
  lower: (operand: ts.Expression) => IrValueId,
  box: (value: IrValueId, operand: ts.Expression) => IrValueId,
  isUnresolvable: (operand: ts.Identifier) => boolean,
): IrValueId {
  if (ts.isPrivateIdentifier(expr.left))
    throw new IrUnsupportedError("operand-coercion-unsupported", "build", "private brand checks need a Prepared plan");
  const endsInThrow = (operand: ts.Expression): boolean => {
    let tail = skipOuterExpressions(operand);
    while (ts.isBinaryExpression(tail) && tail.operatorToken.kind === ts.SyntaxKind.CommaToken)
      tail = skipOuterExpressions(tail.right);
    return ts.isIdentifier(tail) && isUnresolvable(tail);
  };
  const unread = () => builder.emitConst({ kind: "bool", value: false }, irBool());
  const key = lower(expr.left);
  if (endsInThrow(expr.left)) return unread();
  const receiver = lower(expr.right);
  if (endsInThrow(expr.right)) return unread();
  return emitPreparedHasProperty(builder, box(receiver, expr.right), box(key, expr.left));
}

/** Shared by the in operator and Object Environment Record binding resolution. */
export function emitPreparedHasProperty(builder: IrFunctionBuilder, receiver: IrValueId, key: IrValueId): IrValueId {
  const result = builder.emitCall(irRuntimeFuncRef(IR_DYNAMIC_IN), [receiver, key], irBool());
  if (result === null) throw new Error("Prepared has-property helper returned no value");
  return result;
}
