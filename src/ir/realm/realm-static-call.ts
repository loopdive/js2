// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The call form of a built-in the realm serves: `Object.<name>(…)` with `Object` the unshadowed global and
 * `%Object.<name>%` native in the catalog (`NATIVE_OBJECT_STATICS`), on the lane where the realm holds the program's
 * objects (closures are function objects there). Every argument is lowered as a carrier in source order, an extra one
 * is evaluated and dropped (`Object.assign` reads every one), a missing one is `undefined`; the call is one front-end
 * helper, which the dynamic-value legalization expands (`program/dynamic-object-statics.ts`).
 *
 * The receiver must be the unchanged global `Object` (`builtin-global-binding.ts`: lib-declared only, never assigned).
 * (#7580) The fold reads no member, and stays right where `Object` is a value because the kernel aborts every write
 * that would change a static the realm holds (`NativeRealmIntrinsic.fixed`), whatever route obtained the object.
 * (#7350 B3a) Beside it, a constant a realm constructor holds (`Number.MAX_VALUE`) and the conversion calls of the
 * wrapper constructors' source-bound plans (`Number(v)`, `Boolean(v)`), (#7697, #8400) and those of `parseInt` /
 * `parseFloat` / `escape` / `unescape`, (#8826) which `Number.parseInt` / `Number.parseFloat` are too, (#8572) the URI
 * functions.
 */
import { hasSpreadArgument } from "../functions/counted-arguments.js";
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { coerceIrNumeric } from "../numeric/numeric-slot-coercion.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import type { IrFunctionBuilder } from "../builder.js";
import { asVal, irDynamic, irVal, type IrValueId } from "../nodes.js";
import {
  createsFunctionObjects,
  dynamicStoreOperand,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { IrUnsupportedError } from "../outcomes.js";
import { type IrMathMethodPlan, IR_MATH_METHOD_TABLE, spelledMathCallee } from "./math-method-table.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { BIGINT_STATICS, SYMBOL_STATICS } from "../../runtime/contracts/native-realm-catalog.js";
import { DATE_CONVERTING_STATICS } from "../../shared/contracts/date-parse.js";
import { IR_DYN_STRING_CALL } from "../../shared/contracts/dynamic-string-call-helper.js";
import { foldMathExtrema, mathExtremaOf, mathExtremaPlan } from "../../shared/contracts/math-extrema.js";
import { MATH_RANDOM, mathParameters } from "../../shared/contracts/math-methods.js";
import {
  isNumberStringFunctionName,
  type NumberStringFunctionName,
  type RealmStringFunctionName,
} from "../../shared/contracts/realm-string-functions.js";
import type { NativeObjectStatic } from "../../runtime/contracts/native-realm-catalog.js";
import { NUMBER_OF_NUMERIC_HELPER } from "../program/dynamic-realm-calls.js";
import { REALM_STRING_FUNCTIONS } from "../program/realm-string-function-contracts.js";
import { IS_ARRAY_HELPER } from "../program/dynamic-array-species.js";
import { CONSOLE_METHODS } from "../../shared/contracts/console-output.js";
import { consoleHelper } from "../program/dynamic-console.js";
import { objectStaticHelper, readsEveryArgument } from "../program/dynamic-object-statics.js";
import {
  identityOnlyKeyRefusal,
  isNativeStringStatic,
  nativeConstantStatic,
  nativeLength,
  nativeObjectStatic,
  realmConstructorId,
  WRAPPER_CONVERSIONS,
} from "../program/builtin-prototype-keys.js";

/** A direct static call needs no lookup only when the program cannot replace the member.
 * Optional chains and spread argument lists still use the ordinary member call. */
function staticMember(call: ts.CallExpression, owner: string, acceptsReceiver: (identifier: ts.Identifier) => boolean) {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return undefined;
  if (callee.expression.text !== owner || callee.questionDotToken || call.questionDotToken) return undefined;
  if (hasSpreadArgument(call)) return undefined;
  return acceptsReceiver(callee.expression) ? callee.name.text : undefined;
}

function consoleOutput(call: ts.CallExpression, acceptsReceiver: RealmGlobals["foldsBuiltinMember"]) {
  const key = staticMember(call, "console", acceptsReceiver);
  return key === undefined ? undefined : CONSOLE_METHODS.find((name) => name === key);
}

/**
 * Direct calls to Object statics and Array.isArray with a proven receiver.
 * Call lowering requires the writable member to fold. A property demand may include calls through a mutable member.
 * (#8532) A spread argument makes it a call through the member's value, whose arguments are counted at run time.
 */
function realmStaticCall(call: ts.CallExpression, acceptsReceiver: (identifier: ts.Identifier) => boolean) {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return undefined;
  const receiver = callee.expression;
  if (callee.questionDotToken || call.questionDotToken || hasSpreadArgument(call)) return undefined;
  if (receiver.text === "Array" && callee.name.text === "isArray") {
    const length = nativeLength(receiver.text, callee.name.text);
    return length !== undefined && acceptsReceiver(receiver) ? { helper: IS_ARRAY_HELPER, length } : undefined;
  }
  const object =
    receiver.text === "Object" && acceptsReceiver(receiver) ? nativeObjectStatic(callee.name.text) : undefined;
  return object && { object, helper: objectStaticHelper(object.name), length: object.length };
}

/** Only Object statics can demand descriptors or source properties. */
export function nativeObjectStaticCall(
  call: ts.CallExpression,
  acceptsReceiver: (identifier: ts.Identifier) => boolean,
) {
  return realmStaticCall(call, acceptsReceiver)?.object;
}

/**
 * (#7574) The `Object` identifier of `Object.prototype.toString.call(v)` (one argument, no spread): the call from-ast
 * lowers as the object tag (`dyn.object_tag`), which reads no value of `Object`.
 */
export function objectTagCallReceiver(call: ts.CallExpression): ts.Identifier | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "call") return undefined;
  const method = callee.expression;
  if (!ts.isPropertyAccessExpression(method) || method.name.text !== "toString") return undefined;
  const prototype = method.expression;
  if (!ts.isPropertyAccessExpression(prototype) || prototype.name.text !== "prototype") return undefined;
  const receiver = prototype.expression;
  return ts.isIdentifier(receiver) &&
    receiver.text === "Object" &&
    call.arguments.length === 1 &&
    !ts.isSpreadElement(call.arguments[0]!)
    ? receiver
    : undefined;
}

/**
 * (#7350 B3a, #7574) What `receiver`, the unchanged global of a realm constructor, reads: nothing where it is the
 * receiver of a form the front end folds (`folded`): a constant it holds (`realmConstantRead`), or in callee position,
 * a native static call (`realmStaticCall`) or the object tag (`objectTagCallReceiver`). Any other
 * position (an argument, an operand, `Object.prototype` passed anywhere) is a read of the value; (#7580) where it is
 * the object of a member access, `member` names the key (`Object.defineProperty` read as a value, `X.prototype`).
 */
export function realmReceiverRead(
  receiver: ts.Identifier,
  globals: RealmGlobals,
): { readonly folded: boolean; readonly member?: string } {
  const access = receiver.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== receiver) return { folded: false };
  const read = { folded: true, member: access.name.text };
  if (realmConstantRead(access, globals.isPristineGlobal) !== undefined) return read;
  // The member chain `receiver` heads, and the call it is the callee of.
  let callee: ts.Expression = access;
  while (ts.isPropertyAccessExpression(callee.parent) && callee.parent.expression === callee) callee = callee.parent;
  const call = callee.parent;
  const folded =
    ts.isCallExpression(call) &&
    call.expression === callee &&
    (callee === access
      ? consoleOutput(call, globals.foldsBuiltinMember) !== undefined ||
        realmStaticCall(call, globals.foldsBuiltinMember) !== undefined ||
        answersRealmNumber(call, globals.foldsBuiltinMember)
      : objectTagCallReceiver(call) === receiver);
  return { ...read, folded };
}

/**
 * (#7350 B3a) `X.<key>` with `X` the unchanged global of a realm constructor and `key` one of its constant value
 * properties (`nativeConstantStatic`: `Number.MAX_VALUE`, …): that number. The fold reads nothing, so the realm holds
 * nothing for it.
 */
export function realmConstantRead(
  access: ts.PropertyAccessExpression,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
): number | undefined {
  const receiver = access.expression;
  return ts.isIdentifier(receiver) && isPristineGlobal(receiver)
    ? nativeConstantStatic(receiver.text, access.name.text)
    : undefined;
}

/**
 * `Number.<CONST>` / `Math.<CONST>` as a constant: (#7106 module-init lever A) off the unshadowed ambient namespace,
 * legacy's own (`ambientNamespaceConstant`); (#7350 B3a) else, on the lane where the realm holds the program's objects,
 * one a realm constructor holds ({@link realmConstantRead}).
 */
export function constantMemberRead(
  access: ts.PropertyAccessExpression,
  inScope: (name: string) => boolean,
  resolver: Pick<IrFromAstResolver, "isAmbientBinding" | "ambientNamespaceConstant"> | undefined,
  host: FunctionObjectLoweringHost,
): number | undefined {
  const receiver = access.expression;
  if (ts.isIdentifier(receiver) && !inScope(receiver.text) && resolver?.isAmbientBinding?.(receiver) === true)
    return resolver.ambientNamespaceConstant?.(access);
  return createsFunctionObjects(host) ? realmConstantRead(access, host.isPristineGlobal) : undefined;
}

/**
 * (#7350 B3a) A source-bound conversion call on that lane (`prepare-number-conversion.ts`): `Number(v)`'s or (#7354 T)
 * `isNaN(v)`'s ToNumber, or `Boolean(v)`'s ToBoolean, of the first argument; every extra one is evaluated and dropped,
 * in source order, before the conversion. A number or a Boolean converts inline, any other operand as a carrier
 * through the legalization (the lane binds no `js.number.from-value`). Without an argument: `absent`, by default the
 * wrapper's own (`WRAPPER_CONVERSIONS`; `isNaN()` converts `undefined`, NaN). (#8378) `numeric`: the call is
 * `Number(v)`, which reads ToNumeric, so a BigInt converts where `isNaN(v)` throws.
 */
export function lowerRealmConversionCall(
  call: ts.CallExpression,
  host: FunctionObjectLoweringHost,
  wrapper: "Number" | "Boolean",
  absent: number | boolean = WRAPPER_CONVERSIONS[wrapper].absent,
  numeric = false,
): IrValueId {
  const [operand, ...extras] = call.arguments;
  const b = host.builder;
  const { to } = WRAPPER_CONVERSIONS[wrapper];
  if (operand === undefined)
    return typeof absent === "number"
      ? b.emitConst({ kind: "f64", value: absent }, irVal({ kind: "f64" }))
      : b.emitConst({ kind: "bool", value: absent }, irVal({ kind: "i32", boolean: true }));
  const value = host.lowerExpression(operand);
  extras.forEach((extra) => host.lowerExpression(extra));
  if (to === "number") return realmToNumber(value, operand, host, numeric);
  const scalar = asVal(b.typeOf(value));
  if (scalar?.kind === "i32" && scalar.boolean === true) return value;
  return b.emitDynTruthy(dynamicStoreOperand(value, operand, host, "conversion operand"));
}

/**
 * (#7697, #8400) A source-bound call of one of {@link REALM_STRING_FUNCTIONS} (`prepare-number-conversion.ts`): every
 * argument evaluated in source order, then ToString of the first (absent, "undefined"), then for `parseInt` ToInt32 of
 * the radix (absent, 0: no radix), then the contract.
 */
export function lowerRealmStringFunctionCall(
  call: ts.CallExpression,
  host: FunctionObjectLoweringHost,
  name: RealmStringFunctionName,
): IrValueId {
  const b = host.builder;
  const values = call.arguments.map((argument) => host.lowerExpression(argument));
  const [string, radix] = call.arguments;
  const answer = () => answerOfStringFunction(name, values, call, host);
  const isDecimal = radix === undefined || (ts.isNumericLiteral(radix) && radix.text === "10");
  return name === "parseInt" && string && isDecimal ? parseIntOfNumber(b, values[0]!, answer) : answer();
}

/** (#9709) `parseInt` of an integer that ToString writes with its digits alone is that integer; `general` answers the rest. */
function parseIntOfNumber(b: IrFunctionBuilder, value: IrValueId, general: () => IrValueId): IrValueId {
  const f64 = irVal({ kind: "f64" });
  const i32 = irVal({ kind: "i32" });
  const number = asVal(b.typeOf(value))?.kind === "f64" ? value : b.numberContent(value);
  if (number === undefined) return general();
  const constant = (of: number) => b.emitConst({ kind: "f64", value: of }, f64);
  const isInteger = b.emitBinary("f64.eq", b.emitUnary("f64.trunc", number, f64), number, i32);
  const hasNoExponent = b.emitBinary("f64.lt", b.emitUnary("f64.abs", number, f64), constant(1e21), i32);
  const isPlain = b.emitBinary("i32.and", isInteger, hasNoExponent, i32);
  // The text of -0 is "0".
  return b.emitIfElseValue(isPlain, () => b.emitBinary("f64.add", number, constant(0), f64), general, f64);
}

function answerOfStringFunction(
  name: RealmStringFunctionName,
  values: readonly IrValueId[],
  { arguments: [string, radix] }: ts.CallExpression,
  host: FunctionObjectLoweringHost,
): IrValueId {
  const b = host.builder;
  const text = string ? host.toStringOf(values[0]!, string) : b.emitStringConst("undefined");
  const f64 = irVal({ kind: "f64" });
  const args = [coerceIrValueToExternref(b, text)];
  if (name === "parseInt" && radix === undefined) args.push(b.emitConst({ kind: "f64", value: 0 }, f64));
  else if (name === "parseInt") {
    const int32 = coerceIrNumeric(b, realmToNumber(values[1]!, radix, host), irVal({ kind: "i32", int32: true }), true);
    args.push(b.emitUnary("f64.convert_i32_s", int32!, f64));
  }
  const contract = irIntrinsicFuncRef(REALM_STRING_FUNCTIONS[name]);
  const answer = irOrdinaryObjectCallableDeclaration(contract)!.results[0]!;
  const result = b.emitCall(contract, args, answer)!;
  // A string answer is a carrier the realm made (`carrierKindOf`): the dynamic value itself.
  return asVal(answer)?.kind === "externref" ? b.emitBox(result, irDynamic()) : result;
}

/**
 * ToNumber of `value`, the evaluated `operand`, on the realm's lane: a number as it is, a Boolean inline, any other
 * operand as a carrier through the legalization. (#8378) `numeric`: `Number(v)`, whose ToNumeric converts a BigInt too.
 */
export function realmToNumber(
  value: IrValueId,
  operand: ts.Expression,
  host: FunctionObjectLoweringHost,
  numeric = false,
): IrValueId {
  const b = host.builder;
  const scalar = asVal(b.typeOf(value));
  if (scalar?.kind === "f64") return value;
  if (scalar?.kind === "i32" && scalar.boolean === true)
    return b.emitUnary("f64.convert_i32_s", value, irVal({ kind: "f64" }));
  const carrier = dynamicStoreOperand(value, operand, host, "conversion operand");
  return numeric && host.mayBeBigInt(operand)
    ? b.emitCall(irRuntimeFuncRef(NUMBER_OF_NUMERIC_HELPER), [carrier], irVal({ kind: "f64" }))!
    : b.emitDynToNumber(carrier);
}

/**
 * (#7934) `String(value)` of a carrier on the realm's lane, or null where `value` is none: §22.1.1.1 describes a
 * Symbol where ToString throws, so the call is its own helper (`program/dynamic-wrapper-constructors.ts`).
 */
export function realmStringCall(
  value: IrValueId,
  operand: ts.Expression,
  host: FunctionObjectLoweringHost,
): IrValueId | null {
  if (!createsFunctionObjects(host)) return null;
  const kind = host.builder.typeOf(value).kind;
  if (kind !== "dynamic" && kind !== "closure") return null;
  const carried = kind === "closure" ? dynamicStoreOperand(value, operand, host, "conversion operand") : value;
  return host.builder.emitCall(irRuntimeFuncRef(IR_DYN_STRING_CALL), [carried], { kind: "string" })!;
}

/** The two answers of `builtin-global-binding.ts` a realm call asks: the name is pristine; `X.k` folds. */
export type RealmGlobals = Pick<FunctionObjectLoweringHost, "isPristineGlobal" | "foldsBuiltinMember">;

/** What a survey of the whole program asks besides. */
export interface SurveyedGlobals extends RealmGlobals {
  /** (#9812) A use of this name asks for the property of a global function that a write may replace. */
  readonly replacesFunction: (name: string) => boolean;
}

/**
 * How deep an argument's object literals hold descriptor fields: a descriptor (`defineProperty`'s third argument) one
 * level, a map of descriptors (`defineProperties`' and `create`'s second) two; any other argument none.
 */
const DESCRIPTOR_DEPTH: Readonly<Partial<Record<NativeObjectStatic, readonly number[]>>> = {
  defineProperty: [0, 0, 1],
  defineProperties: [0, 2],
  create: [0, 2],
};

/** Whether an Object static may convert this operand with ToPropertyDescriptor. The actual call still dispatches normally. */
export function mayReadDescriptorOperand(value: ts.Expression, globals: RealmGlobals): boolean {
  let argument = outermostParenthesized(value);
  let depth = 1;
  const property = argument.parent;
  if (
    ts.isPropertyAssignment(property) &&
    property.initializer === argument &&
    ts.isObjectLiteralExpression(property.parent)
  ) {
    argument = outermostParenthesized(property.parent);
    depth++;
  }
  const call = argument.parent;
  if (!ts.isCallExpression(call)) return false;
  const name = nativeObjectStaticCall(call, globals.isPristineGlobal)?.name;
  return !!name && DESCRIPTOR_DEPTH[name]?.[call.arguments.indexOf(argument)] === depth;
}

/** (#8402) `Math.random` has no numeric intrinsic: the realm's generator answers it, on this lane alone. */
const RANDOM_PLAN = { contract: "js.object.math-random" } as const;

/**
 * (#7564) `Math.<method>(…)` off the unchanged global `Math`, whose intrinsic converts each argument (ToNumber).
 * `spelledMathCallee` also names a computed `Math["<method>"]`, but `foldsBuiltinMember` folds a dot member only, so on
 * this path the computed form stays refused (#7883's scope note).
 */
export function realmMathPlan(
  call: ts.CallExpression,
  foldsBuiltinMember: (identifier: ts.Identifier) => boolean,
): IrMathMethodPlan | typeof RANDOM_PLAN | undefined {
  const callee = spelledMathCallee(call);
  if (callee === undefined || !foldsBuiltinMember(callee.receiver)) return undefined;
  return callee.method === MATH_RANDOM ? RANDOM_PLAN : IR_MATH_METHOD_TABLE[callee.method];
}

/**
 * (#8826) `Number.parseInt(…)` or `Number.parseFloat(…)` off the unchanged global `Number`: the member is the global
 * function of its name (§21.1.2.12-13), so the call is that function's.
 */
export function numberStringFunctionCall(
  call: ts.CallExpression,
  foldsBuiltinMember: (identifier: ts.Identifier) => boolean,
): NumberStringFunctionName | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return undefined;
  if (callee.expression.text !== "Number" || ts.isOptionalChain(call) || call.arguments.some(ts.isSpreadElement))
    return undefined;
  const { text } = callee.name;
  return isNumberStringFunctionName(text) && foldsBuiltinMember(callee.expression) ? text : undefined;
}

/** A fold of a built-in's member that converts its own arguments and answers a number: `Math`'s, and `Number`'s two. */
export const answersRealmNumber = (
  call: ts.CallExpression,
  foldsBuiltinMember: (identifier: ts.Identifier) => boolean,
): boolean =>
  realmMathPlan(call, foldsBuiltinMember) !== undefined ||
  numberStringFunctionCall(call, foldsBuiltinMember) !== undefined;

/** Only primitive, known inputs. Never run user conversion or an approximation at compile time. */
function knownMathInput(input: ts.Expression | undefined, host: RealmGlobals): number | undefined {
  if (!input) return NaN;
  if (ts.isNumericLiteral(input)) return Number(input.text);
  if (ts.isPropertyAccessExpression(input)) return realmConstantRead(input, host.isPristineGlobal);
  if (ts.isIdentifier(input) && host.isPristineGlobal(input)) {
    if (input.text === "Infinity") return Infinity;
    if (input.text === "NaN" || input.text === "undefined") return NaN;
  }
  if (
    ts.isPrefixUnaryExpression(input) &&
    (input.operator === ts.SyntaxKind.MinusToken || input.operator === ts.SyntaxKind.PlusToken)
  ) {
    const x = knownMathInput(input.operand, host);
    return x === undefined || input.operator === ts.SyntaxKind.PlusToken ? x : -x;
  }
  return undefined;
}

/** ECMA-262 §21.3.2. Interior inputs still require the regular provider. */
function exactUnaryBoundary(intrinsic: IrMathMethodPlan["intrinsic"], x: number): number | undefined {
  switch (intrinsic) {
    case "math.asinh":
    case "math.sinh":
    case "math.cbrt":
      return x === 0 || !Number.isFinite(x) ? x : undefined;
    case "math.cosh":
      if (x === 0) return 1;
      return Number.isFinite(x) ? undefined : Math.abs(x);
    case "math.tanh":
      return x === 0 || !Number.isFinite(x) ? Math.sign(x) : undefined;
    case "math.expm1":
      if (x === -Infinity) return -1;
      return x === 0 || !Number.isFinite(x) ? x : undefined;
    case "math.acosh":
      if (x < 1 || Number.isNaN(x)) return NaN;
      return x === 1 ? 0 : x === Infinity ? x : undefined;
    case "math.atanh":
      if (Math.abs(x) > 1 || Number.isNaN(x)) return NaN;
      return Math.abs(x) === 1 ? x * Infinity : x === 0 ? x : undefined;
    case "math.log1p":
      if (x < -1 || Number.isNaN(x)) return NaN;
      if (x === -1) return -Infinity;
      return x === 0 || x === Infinity ? x : undefined;
    default:
      return undefined;
  }
}

/**
 * Evaluate all arguments before ToNumber, including arguments after a NaN. `min` and `max` convert every argument;
 * any other method converts its parameters only, reading a missing one as `undefined` (NaN) and dropping an extra one
 * once evaluated (§21.3.2).
 */
export function lowerRealmMathCall(call: ts.CallExpression, host: FunctionObjectLoweringHost): IrValueId | undefined {
  const plan = realmMathPlan(call, host.foldsBuiltinMember);
  if (!plan) return undefined;
  const values = call.arguments.map((arg) => host.lowerExpression(arg, irVal({ kind: "f64" })));
  if ("contract" in plan) return host.builder.emitCall(irIntrinsicFuncRef(plan.contract), [], irVal({ kind: "f64" }));
  const position = call.getSourceFile().getLineAndCharacterOfPosition(call.getStart());
  const emit = (operands: IrValueId[]) =>
    host.builder.emitIntrinsic(plan.intrinsic, operands, { line: position.line + 1, column: position.character });
  const f64 = (value: number) => host.builder.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  const toNumber = (v: IrValueId, i: number) => realmToNumber(v, call.arguments[i]!, host);
  if (plan.arity === 1) {
    const input = knownMathInput(call.arguments[0], host);
    const exact = input === undefined ? undefined : exactUnaryBoundary(plan.intrinsic, input);
    if (exact !== undefined) return f64(exact);
  }
  const extrema = mathExtremaOf(plan.intrinsic);
  if (extrema === undefined) {
    return emit(mathParameters(plan, values.slice(0, plan.arity).map(toNumber), () => f64(NaN)));
  }
  const { empty } = mathExtremaPlan(extrema);
  return foldMathExtrema(
    values.map(toNumber),
    (a, b) => emit([a, b]),
    () => f64(empty),
  );
}

/** The constructor families that take every argument of a call or `new` as a carrier. */
const CARRIER_ARGUMENT_FAMILIES: ReadonlySet<string | undefined> = new Set([
  "error",
  "regexp",
  "proxy",
  "date",
  "array",
  "bigint",
  "symbol",
  "promise",
  "buffer",
  "sharedBuffer",
  "typedArray",
  "bigintArray",
  "weakHolder",
]);

/** The statics whose method converts or checks its leading operands (how many) at dispatch: (#8205), (#8502). */
const DISPATCH_CONVERTS: Readonly<Record<string, { readonly names: readonly string[]; readonly operands: number }>> = {
  Symbol: { names: SYMBOL_STATICS, operands: 1 },
  BigInt: { names: BIGINT_STATICS, operands: 2 },
};
function dispatchConverts(ctor: string, name: string, index: number): boolean {
  const statics = Object.hasOwn(DISPATCH_CONVERTS, ctor) ? DISPATCH_CONVERTS[ctor] : undefined;
  return statics !== undefined && index < statics.operands && statics.names.includes(name);
}

/**
 * (#7354 O1) The flow rule's exemption: an argument of a native `Object` static is taken as a carrier whatever the
 * lib's signature types it (`PropertyDescriptor`'s `enumerable: boolean` does not bind a test262 `enumerable: 1`);
 * (#7354 G1) so is an argument of a call or `new` of an Error constructor the realm holds (the lib's
 * `message?: string` does not bind a message object, which ToString reads through the program); (#7564) so is an
 * argument of a pristine `Math` method call, which converts it, or a direct Date, Array, (#7699) RegExp, (#7732)
 * BigInt, (#7934) Symbol, (#8040) Promise, (#8570) WeakRef or FinalizationRegistry, or (#7932) buffer constructor
 * argument, (#8039) a Proxy's target or handler (its traps take carriers), or (#7933) the iterable of `new` of a keyed
 * collection, whose values, and a Map's entries, the constructor reads by [[Get]]. RegExp reads ordinary pattern and
 * flags object fields through runtime ToString. Array distinguishes a single numeric length from element values using
 * their runtime kinds.
 */
export function realmBuiltinOperand(node: ts.Expression, globals: RealmGlobals): boolean {
  const call = node.parent;
  if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || !call.arguments?.includes(node)) return false;
  if (ts.isIdentifier(call.expression) && globals.isPristineGlobal(call.expression)) {
    const family = realmConstructorId(call.expression.text)?.family;
    if (CARRIER_ARGUMENT_FAMILIES.has(family) || (family === "collection" && ts.isNewExpression(call))) return true;
  }
  if (!ts.isCallExpression(call)) return false;
  if (answersRealmNumber(call, globals.foldsBuiltinMember)) return true;
  const member = ts.isPropertyAccessExpression(call.expression) ? call.expression : undefined;
  if (
    member &&
    ts.isIdentifier(member.expression) &&
    ((member.expression.text === "Date" && DATE_CONVERTING_STATICS.includes(member.name.text)) ||
      (member.expression.text === "String" && isNativeStringStatic(member.name.text)) ||
      dispatchConverts(member.expression.text, member.name.text, call.arguments.indexOf(node))) &&
    globals.isPristineGlobal(member.expression)
  )
    return true;
  return realmStaticCall(call, globals.foldsBuiltinMember) !== undefined;
}

/**
 * The own keys of its first argument `Object.<name>` names as constants in `keys`, its second: a string literal key,
 * the names of a literal descriptor map; `create`'s first argument is a prototype, whose own keys it names none of.
 */
function constantOwnKeys(name: NativeObjectStatic, keys: ts.Expression): readonly string[] {
  switch (name) {
    case "create":
    case "freeze":
    case "isExtensible":
    case "isFrozen":
    case "isSealed":
    case "preventExtensions":
    case "seal":
      return [];
    case "defineProperties":
      return ts.isObjectLiteralExpression(keys)
        ? keys.properties.flatMap(({ name }) =>
            name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? [name.text] : [],
          )
        : [];
    default:
      return ts.isStringLiteralLike(keys) ? [keys.text] : [];
  }
}

/**
 * (#7350 B3a) The refusal of `Object.<name>(X, …)` where `X` is the pristine global of a realm constructor whose
 * identity row lacks a key the call names as a constant (`identityOnlyKeyRefusal`); a key known only at run time
 * reaches the kernel, which aborts.
 */
function identityOnlyTargetRefusal(
  call: ts.CallExpression,
  name: NativeObjectStatic,
  host: FunctionObjectLoweringHost,
): string | undefined {
  const [target, keys] = call.arguments;
  const ctor =
    target !== undefined && ts.isIdentifier(target) && host.isPristineGlobal(target)
      ? realmConstructorId(target.text)
      : undefined;
  if (ctor === undefined || keys === undefined) return undefined;
  return constantOwnKeys(name, keys)
    .map((key) => identityOnlyKeyRefusal(ctor, key))
    .find((refusal) => refusal !== undefined);
}

/** The lowered call, or `null` when `call` is not such a static here. */
export function tryLowerRealmStaticCall(call: ts.CallExpression, host: FunctionObjectLoweringHost): IrValueId | null {
  if (!createsFunctionObjects(host)) return null;
  const ofNumber = numberStringFunctionCall(call, host.foldsBuiltinMember);
  if (ofNumber !== undefined) return lowerRealmStringFunctionCall(call, host, ofNumber);
  const output = consoleOutput(call, host.foldsBuiltinMember);
  if (output) {
    const args = call.arguments.map((argument) =>
      dynamicStoreOperand(host.lowerExpression(argument), argument, host, "console argument"),
    );
    return host.builder.emitCall(irRuntimeFuncRef(consoleHelper(output)), args, irDynamic());
  }
  const native = realmStaticCall(call, host.foldsBuiltinMember);
  if (!native) return null;
  const { object, helper, length } = native;
  const refused = object && identityOnlyTargetRefusal(call, object.name, host);
  if (refused !== undefined)
    throw new IrUnsupportedError("call-resolution-unsupported", "build", `ir/from-ast: ${refused} (${host.funcName})`);
  const values = call.arguments.map((argument) =>
    dynamicStoreOperand(host.lowerExpression(argument), argument, host, "realm static argument"),
  );
  const args = Array.from(
    { length: object && readsEveryArgument(object.name) ? Math.max(length, values.length) : length },
    (_, index) => values[index] ?? host.builder.emitDynUndefined(JS_TAG_IDS.Undefined),
  );
  return host.builder.emitCall(irRuntimeFuncRef(helper), args, irDynamic());
}
