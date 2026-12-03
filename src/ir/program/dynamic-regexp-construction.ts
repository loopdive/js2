// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699) `new RegExp(p[, f])` and `RegExp(p[, f])` (§22.2.4.1) for a `p` that is no RegExp object: RegExpInitialize's
 * ToString of the pattern, then of the flags (`undefined` or absent is ""), and the realm's
 * `js.object.construct-regexp`, which parses the flags, compiles the pattern at run time (a SyntaxError for an invalid
 * one) and allocates the realm RegExp object. A call and a construct answer alike: a call returns `p` itself only when
 * `p` is a RegExp, which aborts here, as does every RegExp `p` (IsRegExp's copy of its source and flags) and every
 * pattern the run-time compiler does not model (its `null`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, type RealmConstruction } from "./dynamic-realm-calls.js";
import { booleanConst } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** RegExpInitialize's ToString of `value` into the carrier `result`: "" where it is absent or `undefined`. */
function initializerString(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const text = b.fresh();
  const empty: Arm = (r) => [b.text("", r)];
  if (value === undefined) return [...empty(text), carried(text, result)];
  const converted: Arm = (r) => b.stringOf(instr, value, r);
  if (!b.kinds.kindsOf(value).includes("undefined")) return [...converted(text), carried(text, result)];
  const isUndefined = b.fresh();
  return [
    ...b.anyKind(instr, ["undefined"], value, isUndefined),
    b.branch(isUndefined, empty, converted, text),
    carried(text, result),
  ];
}

/** Whether the pattern is a realm RegExp object, into `result`: only an object may be one. */
function isRegExpPattern(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  pattern: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const isObject = b.fresh();
  return [
    ...b.anyKind(instr, ["object"], pattern, isObject),
    b.branch(
      isObject,
      (r) => [realmCall("js.object.is-regexp", [pattern], r)],
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
  ];
}

/** Construct a RegExp from evaluated arguments: the pattern's and the flags' strings, then the realm's object. */
export function dynamicRegExpConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const [pattern, flags] = args;
  const construct: Arm = (r) => {
    const [source, flagText, made, outside] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      ...initializerString(b, instr, pattern, source),
      ...initializerString(b, instr, flags, flagText),
      realmCall("js.object.construct-regexp", [source, flagText], made),
      { kind: "unary", op: "ref.is_null", rand: made, result: outside, resultType: BOOLEAN },
      b.branch(
        outside,
        (s) => b.abort(instr, "RegExp pattern outside the run-time compiler", s),
        (s) => [carried(made, s)],
        r,
        CARRIER,
      ),
    ];
  };
  if (pattern === undefined || !b.kinds.kindsOf(pattern).includes("object")) return construct(instr.result!);
  const copies = b.fresh();
  return [
    ...isRegExpPattern(b, instr, pattern, copies),
    b.branch(copies, (r) => b.abort(instr, "RegExp construction from a RegExp", r), construct, instr.result!, CARRIER),
  ];
}
