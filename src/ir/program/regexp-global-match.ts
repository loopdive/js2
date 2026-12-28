// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { regexpGetterId } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_GLOBAL_ANSWER } from "../../shared/contracts/regexp-global-answer.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import { namedKey, realmCall, typeError } from "./dynamic-realm-calls.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  I32,
  booleanOf,
  carried,
  i32Const,
  nullConst,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { INDEX, readSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import { appendAt, emptyArray, wherePositive } from "./dynamic-array-like.js";
import { lengthNumber } from "./dynamic-number-steps.js";
import { positions, stringLength } from "./string-positions.js";
import { codePointWidth, holdsLiteral } from "./string-operands.js";

export function setLastIndex(b: ObjectStaticBuilders, regexp: IrValueId, key: IrValueId, value: IrValueId): IrInstr[] {
  const ok = b.fresh();
  return [
    objectOperation(b, "set", [regexp, key, value, regexp], ok),
    statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, "Cannot assign to read only property 'lastIndex'")),
  ];
}

/** ToString(Get(`regexp`, "flags")) into the string carrier `result`: what @@match and @@replace read their flags from. */
export function flagsString(b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, result: IrValueId): IrInstr[] {
  const [flags, text] = [b.fresh(), b.fresh()];
  const read = getNamedOf(b, regexp, "flags", flags);
  return [...read.instrs, read.get, ...b.stringOf(instr, flags, text), carried(text, result)];
}

const nullResult: Arm = (r) => [nullConst(r)];

/** Whether the realm's i32 answer `flags` is `expected`, into `same`. */
export function flagsAnswer(b: ObjectStaticBuilders, flags: IrValueId, expected: number, same: IrValueId): IrInstr[] {
  const constant = b.fresh();
  return [i32Const(expected, constant), booleanOf("i32.eq", flags, constant, same)];
}

/**
 * (#10399) After ToString of the subject the exec probe proves the RegExp brand, unchanged same-realm prototype
 * and sole own lastIndex without calling user code. The guard covers flags and all of its component getters.
 * %RegExp.prototype% itself can answer zero to the global probe, so always check the brand first.
 */
function probeGlobal(b: ObjectStaticBuilders, regexp: IrValueId, result: IrValueId): IrInstr[] {
  const [execSelector, exec, missed] = Array.from({ length: 3 }, b.fresh);
  return [
    i32Const(1, execSelector),
    realmCall("js.object.own-regexp-method", [regexp, execSelector], exec),
    { kind: "unary", op: "ref.is_null", rand: exec, result: missed, resultType: BOOLEAN },
    b.branch(
      missed,
      (r) => [i32Const(REGEXP_GLOBAL_ANSWER.shadowed, r)],
      (r) => [realmCall("js.object.regexp-global", [regexp], r)],
      result,
      I32,
    ),
  ];
}

/** Return the actual flags string for the global loop, else null. A proven global match needs no search for g. */
function globalMatchFlags(b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, result: IrValueId): IrInstr[] {
  const [answer, single] = [b.fresh(), b.fresh()];
  const pristine: Arm = (r) => {
    const getter = b.fresh();
    return [
      ...b.realmIntrinsic(regexpGetterId("flags"), getter),
      realmCall("js.object.call-getter", [getter, regexp], r),
    ];
  };
  const observe: Arm = (r) => {
    const flags = b.fresh();
    const body = flagsString(b, instr, regexp, flags);
    const global = holdsLiteral(b, body, flags, "g");
    return [...body, b.branch(global, (v) => [carried(flags, v)], nullResult, r, CARRIER)];
  };
  const read: Arm = (r) => {
    const global = b.fresh();
    return [
      ...flagsAnswer(b, answer, REGEXP_GLOBAL_ANSWER.global, global),
      b.branch(global, pristine, observe, r, CARRIER),
    ];
  };
  return [
    ...probeGlobal(b, regexp, answer),
    { kind: "unary", op: "i32.eqz", rand: answer, result: single, resultType: BOOLEAN },
    b.branch(single, nullResult, read, result, CARRIER),
  ];
}

/** RegExp.prototype[@@match] (§22.2.6.8). Both non-global paths share a single RegExpExec. */
export function regexpMatchResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  exec: Arm,
  result: IrValueId,
): IrInstr[] {
  const [flags, single] = [b.fresh(), b.fresh()];
  return [
    ...globalMatchFlags(b, instr, regexp, flags),
    { kind: "unary", op: "ref.is_null", rand: flags, result: single, resultType: BOOLEAN },
    b.branch(single, exec, (r) => globalMatch(b, instr, regexp, subject, flags, exec, r), result, CARRIER),
  ];
}

/** AdvanceStringIndex over a full Number cursor. Only the UTF-16 read saturates to an i32. */
function advance(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  unicode: IrValueId,
): IrInstr[] {
  const [value, index, text, next, boxed] = Array.from({ length: 5 }, b.fresh);
  const last = getNamedOf(b, regexp, "lastIndex", value);
  const body: IrInstr[] = [
    ...last.instrs,
    last.get,
    ...lengthNumber(b, instr, value, index),
    b.intrinsic(instr, "js.value.as_string", [subject], text),
  ];
  const p = positions(b.fresh, body);
  const width = codePointWidth(b, body, text, p.integer(index));
  const amount = p.asNumber(p.select(unicode, width, p.constant(1)));
  return [
    ...body,
    { kind: "binary", op: "f64.add", lhs: index, rhs: amount, result: next, resultType: F64 },
    b.intrinsic(instr, "js.number.box", [next], boxed),
    ...setLastIndex(b, regexp, last.key, boxed),
  ];
}

/**
 * The loop of RegExp.prototype[@@match] (§22.2.6.8 step 8) and (#8347) [@@replace] (§22.2.6.11 step 11) over a global
 * RegExp: lastIndex = 0, then `exec` until it answers `null`, `visit` of each match with `matched` =
 * ToString(Get(match, "0")), and AdvanceStringIndex of lastIndex past an empty match (`flags`, the string, decides
 * fullUnicode). Every iteration re-reads exec, including after user callbacks.
 */
export function eachGlobalMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  flags: IrValueId,
  exec: Arm,
  visit: (match: IrValueId, matched: IrValueId) => IrInstr[],
): IrInstr[] {
  const body: IrInstr[] = [];
  const unicode = fullUnicode(b, body, flags);
  const [zero, boxed, match, missing, hit] = Array.from({ length: 5 }, b.fresh);
  const last = namedKey(b, "lastIndex");
  return [
    ...body,
    numberConst(0, zero),
    b.intrinsic(instr, "js.number.box", [zero], boxed),
    ...last.instrs,
    ...setLastIndex(b, regexp, last.key, boxed),
    {
      kind: "while.loop",
      cond: [
        ...exec(match),
        ...b.anyKind(instr, ["null"], match, missing),
        { kind: "unary", op: "i32.eqz", rand: missing, result: hit, resultType: BOOLEAN },
      ],
      condValue: hit,
      body: takeMatch(b, instr, regexp, subject, unicode, match, (matched) => visit(match, matched)),
      result: null,
      resultType: null,
    },
  ];
}

/** Whether `flags`, the string, holds `u` or `v`, computed in `body`. */
export function fullUnicode(b: ObjectStaticBuilders, body: IrInstr[], flags: IrValueId): IrValueId {
  const unicode = b.fresh();
  const [u, v] = [holdsLiteral(b, body, flags, "u"), holdsLiteral(b, body, flags, "v")];
  body.push({ kind: "binary", op: "i32.or", lhs: u, rhs: v, result: unicode, resultType: BOOLEAN });
  return unicode;
}

/**
 * One `match` of a global `regexp`: `visit` with its text, ToString(Get(match, "0")), then lastIndex past an empty one.
 */
export function takeMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  unicode: IrValueId,
  match: IrValueId,
  visit: (matched: IrValueId) => IrInstr[],
): IrInstr[] {
  const [element, matched, length, none, empty] = Array.from({ length: 5 }, b.fresh);
  return [
    numberConst(0, none),
    ...getIndex(b, match, none, element),
    ...b.stringOf(instr, element, matched),
    ...visit(matched),
    stringLength(matched, length),
    { kind: "binary", op: "f64.eq", lhs: length, rhs: none, result: empty, resultType: BOOLEAN },
    statementIf(empty, advance(b, instr, regexp, subject, unicode)),
  ];
}

/** RegExp.prototype[@@match]'s global answer: the Array of every matched string ({@link eachGlobalMatch}), or `null` for none. */
function globalMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  flags: IrValueId,
  exec: Arm,
  result: IrValueId,
): IrInstr[] {
  const [array, size] = [b.fresh(), b.fresh()];
  const count = b.slot("global match count", INDEX);
  const collect = (_: IrValueId, matched: IrValueId): IrInstr[] => {
    const boxed = b.fresh();
    return [carried(matched, boxed), ...appendAt(b, count, array, boxed)];
  };
  return [
    ...emptyArray(b, array, count),
    ...eachGlobalMatch(b, instr, regexp, subject, flags, exec, collect),
    readSlot(count, size),
    ...wherePositive(b, size, (r) => [carried(array, r)], nullResult, result),
  ];
}
