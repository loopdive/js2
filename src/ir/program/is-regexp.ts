// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699, #8056, #8410) What makes a value a RegExp: the [[RegExpMatcher]] slot, and IsRegExp (§7.2.8), which reads
 * @@match first.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import { realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { type Arm, booleanConst, holdsObject } from "./dynamic-value-chains.js";
import { holdsFamily, mayReplaceSymbolMethod, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, statementIf } from "./dynamic-value-types.js";
import { argumentString, holdsLiteral } from "./string-operands.js";
import { getSymbolProperty } from "./string-symbol-protocol.js";

/**
 * (#7699) Whether `value` has [[RegExpMatcher]], into `result`: an object the realm made a RegExp. (#9735) `test` may ask
 * for one that can be compiled again, too.
 */
export function isRealmRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  test: "js.object.is-regexp" | "js.object.regexp-recompiles" = "js.object.is-regexp",
): IrInstr[] {
  const isObject = b.fresh();
  return [
    ...b.anyKind(instr, ["object"], value, isObject),
    b.branch(
      isObject,
      (r) => [realmCall(test, [value], r)],
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
  ];
}

/**
 * IsRegExp(`value`) (§7.2.8) into `result`, and whether `value` is a realm RegExp into `branded`. In a program that
 * cannot reach Symbol.match the original @@match is present on a realm RegExp, on %RegExp.prototype% itself and on an
 * ordinary object inheriting it, which a program reaches without allocating a branded RegExp. (#8410) One that can may
 * hold @@match on any object: {@link byMatchProperty}.
 */
export function isRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  branded: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (mayReplaceSymbolMethod(b.program.objects, "match")) return byMatchProperty(b, instr, value, branded, result);
  const inherited = b.fresh();
  return [
    ...isRealmRegExp(b, instr, value, branded),
    ...hasDefaultRegExpMatch(b, instr, value, inherited),
    { kind: "binary", op: "i32.or", lhs: branded, rhs: inherited, result, resultType: BOOLEAN },
  ];
}

/** IsRegExp's steps as they are: ToBoolean of the object's @@match, or [[RegExpMatcher]] where it is `undefined`. */
function byMatchProperty(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  branded: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const object = holdsObject(b, instr, value);
  const read: Arm = (r) => {
    const [matcher, truth, absent, slot] = Array.from({ length: 4 }, b.fresh);
    return [
      ...getSymbolProperty(b, instr, "IsRegExp", value, "match")(matcher),
      b.intrinsic(instr, "js.value.to_boolean", [matcher], truth),
      ...b.anyKind(instr, ["undefined"], matcher, absent),
      { kind: "binary", op: "i32.and", lhs: absent, rhs: branded, result: slot, resultType: BOOLEAN },
      { kind: "binary", op: "i32.or", lhs: truth, rhs: slot, result: r, resultType: BOOLEAN },
    ];
  };
  return [
    ...(holdsFamily(b.program, "regexp") ? isRealmRegExp(b, instr, value, branded) : [booleanConst(false, branded)]),
    ...object.instrs,
    b.branch(object.cond, read, (r) => [booleanConst(false, r)], result, BOOLEAN),
  ];
}

/** Whether `pattern` is %RegExp.prototype% or an object inheriting it, into `result`. */
export function hasDefaultRegExpMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  pattern: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [object, prototype, same, inherited] = Array.from({ length: 4 }, b.fresh);
  return [
    ...b.anyKind(instr, ["object"], pattern, object),
    b.branch(
      object,
      (r) => [
        ...b.realmIntrinsic(REGEXP_PROTOTYPE_ID, prototype),
        b.intrinsic(instr, "js.value.strict_eq", [pattern, prototype], same),
        realmCall("js.object.inherits", [pattern, prototype], inherited),
        { kind: "binary", op: "i32.or", lhs: same, rhs: inherited, result: r, resultType: BOOLEAN },
      ],
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
  ];
}

/** Whether IsRegExp may hold of `value`: only of an object, and of none without the RegExp family or Symbol.match. */
export const mayBeRegExp = (b: ObjectStaticBuilders, value: IrValueId | undefined): value is IrValueId =>
  value !== undefined &&
  objectKinds(b.kinds.kindsOf(value)).length > 0 &&
  (mayReplaceSymbolMethod(b.program.objects, "match") || holdsFamily(b.program, "regexp"));

/** (#8411) `method`'s TypeError where IsRegExp(`regexp`) and its `flags` hold no `g` (§22.1.3.14, .20, step 2.b). */
export function requireGlobal(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  regexp: IrValueId | undefined,
): IrInstr[] {
  if (!mayBeRegExp(b, regexp)) return [];
  const [branded, matches, flags, missing, text] = Array.from({ length: 5 }, b.fresh);
  const refuse = (message: string) => typeError({ ...b, carrier: CARRIER }, `${method}: ${message}`);
  const read = getNamedOf(b, regexp, "flags", flags);
  const converted = argumentString(b, instr, flags, text);
  const global = holdsLiteral(b, converted, text, "g");
  return [
    ...isRegExp(b, instr, regexp, branded, matches),
    statementIf(matches, [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", "null"], flags, missing),
      statementIf(missing, refuse("the RegExp's flags are null or undefined")),
      ...converted,
      statementIf(global, [], refuse("the RegExp is not global")),
    ]),
  ];
}

/** (#8056) IsRegExp(`value`) (§7.2.8) is `method`'s TypeError, else `plain`. */
export function unlessIsRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  value: IrValueId | undefined,
  plain: Arm,
): Arm {
  if (!mayBeRegExp(b, value)) return plain;
  const regexp: Arm = (r) =>
    typeErrorAnswer(b, instr, `First argument to ${method} must not be a regular expression`, r);
  return (r) => {
    const [branded, matches] = [b.fresh(), b.fresh()];
    return [...isRegExp(b, instr, value, branded, matches), b.branch(matches, regexp, plain, r, CARRIER)];
  };
}
