// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699, #8056, #8410) What makes a value a RegExp: the [[RegExpMatcher]] slot, and IsRegExp (§7.2.8), which reads
 * @@match first.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { unlessProxy } from "./proxy-target-checks.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { type Arm, booleanConst, holdsObject } from "./dynamic-value-chains.js";
import { holdsFamily, mayReplaceSymbolMethod, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { getSymbolProperty } from "./string-symbol-protocol.js";

/** (#7699) Whether `value` has [[RegExpMatcher]], into `result`: an object the realm made a RegExp. */
export function isRealmRegExp(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const isObject = b.fresh();
  return [
    ...b.anyKind(instr, ["object"], value, isObject),
    b.branch(
      isObject,
      (r) => [realmCall("js.object.is-regexp", [value], r)],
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
  const read = (held: IrValueId): Arm => {
    const [matcher, truth, absent, slot] = Array.from({ length: 4 }, b.fresh);
    return (r) => [
      ...getSymbolProperty(b, instr, "IsRegExp", held, "match")(matcher),
      b.intrinsic(instr, "js.value.to_boolean", [matcher], truth),
      ...b.anyKind(instr, ["undefined"], matcher, absent),
      { kind: "binary", op: "i32.and", lhs: absent, rhs: branded, result: slot, resultType: BOOLEAN },
      { kind: "binary", op: "i32.or", lhs: truth, rhs: slot, result: r, resultType: BOOLEAN },
    ];
  };
  return [
    ...(holdsFamily(b.program, "regexp") ? isRealmRegExp(b, instr, value, branded) : [booleanConst(false, branded)]),
    ...object.instrs,
    b.branch(
      object.cond,
      unlessProxy(b, instr, value, "IsRegExp of a Proxy", read, BOOLEAN),
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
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

/**
 * (#8056) IsRegExp(`value`) (§7.2.8) is `method`'s TypeError, else `plain`. Only an object can be one, and none without
 * the RegExp family in a program that cannot reach Symbol.match.
 */
export function unlessIsRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  value: IrValueId | undefined,
  plain: Arm,
): Arm {
  if (value === undefined || objectKinds(b.kinds.kindsOf(value)).length === 0) return plain;
  if (!mayReplaceSymbolMethod(b.program.objects, "match") && !holdsFamily(b.program, "regexp")) return plain;
  const regexp: Arm = (r) =>
    typeErrorAnswer(b, instr, `First argument to ${method} must not be a regular expression`, r);
  return (r) => {
    const [branded, matches] = [b.fresh(), b.fresh()];
    return [...isRegExp(b, instr, value, branded, matches), b.branch(matches, regexp, plain, r, CARRIER)];
  };
}
