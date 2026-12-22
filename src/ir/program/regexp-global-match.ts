// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, namedKey, realmCall, typeError } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { INDEX, readSlot } from "./dynamic-index-loop.js";
import { appendAt, emptyArray, wherePositive } from "./dynamic-array-like.js";
import { lengthNumber } from "./dynamic-number-steps.js";
import { positions, stringLength } from "./string-positions.js";
import { holdsLiteral } from "./string-operands.js";

export function setLastIndex(b: ObjectStaticBuilders, regexp: IrValueId, key: IrValueId, value: IrValueId): IrInstr[] {
  const ok = b.fresh();
  return [
    realmCall("js.object.set", [regexp, key, value, regexp], ok),
    statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, "Cannot assign to read only property 'lastIndex'")),
  ];
}

/** ToString(Get(`regexp`, "flags")) into the string carrier `result`: what @@match and @@replace read their flags from. */
export function flagsString(b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, result: IrValueId): IrInstr[] {
  const [flags, text] = [b.fresh(), b.fresh()];
  const read = getNamed(b, regexp, "flags", flags);
  return [...read.instrs, read.get, ...b.stringOf(instr, flags, text), carried(text, result)];
}

/** AdvanceStringIndex over a full Number cursor. Only the UTF-16 read saturates to an i32. */
function advance(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  unicode: IrValueId,
): IrInstr[] {
  const [value, index, next, boxed] = Array.from({ length: 4 }, b.fresh);
  const last = getNamed(b, regexp, "lastIndex", value);
  const body: IrInstr[] = [...last.instrs, last.get, ...lengthNumber(b, instr, value, index)];
  const p = positions(b.fresh, body),
    at = p.integer(index),
    one = p.constant(1);
  const surrogate = (position: IrValueId, low: number) => {
    const [unit, lo, hi, within] = Array.from({ length: 4 }, b.fresh);
    body.push(realmCall("js.object.string-char-code-at", [subject, position], unit));
    const code = p.integer(unit);
    const lower = p.constant(low),
      upper = p.constant(low + 0x400);
    body.push(
      { kind: "binary", op: "i32.ge_u", lhs: code, rhs: lower, result: lo, resultType: BOOLEAN },
      { kind: "binary", op: "i32.lt_u", lhs: code, rhs: upper, result: hi, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: lo, rhs: hi, result: within, resultType: BOOLEAN },
    );
    return within;
  };
  const high = surrogate(at, 0xd800),
    low = surrogate(p.add(at, one), 0xdc00);
  const [pair, two] = [b.fresh(), b.fresh()];
  body.push(
    { kind: "binary", op: "i32.and", lhs: high, rhs: low, result: pair, resultType: BOOLEAN },
    { kind: "binary", op: "i32.and", lhs: pair, rhs: unicode, result: two, resultType: BOOLEAN },
  );
  const amount = p.asNumber(p.select(two, p.constant(2), one));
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
  const first = getNamed(b, match, "0", element);
  return [
    ...first.instrs,
    first.get,
    ...b.stringOf(instr, element, matched),
    ...visit(matched),
    stringLength(matched, length),
    numberConst(0, none),
    { kind: "binary", op: "f64.eq", lhs: length, rhs: none, result: empty, resultType: BOOLEAN },
    statementIf(empty, advance(b, instr, regexp, subject, unicode)),
  ];
}

/** RegExp.prototype[@@match]'s global answer: the Array of every matched string ({@link eachGlobalMatch}), or `null` for none. */
export function globalMatch(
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
  const none: Arm = (r) => [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: r, resultType: CARRIER }];
  return [
    ...emptyArray(b, array, count),
    ...eachGlobalMatch(b, instr, regexp, subject, flags, exec, collect),
    readSlot(count, size),
    ...wherePositive(b, size, (r) => [carried(array, r)], none, result),
  ];
}
