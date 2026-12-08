// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, typeError } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { indexKey } from "./dynamic-array-like.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import { positions, stringLength } from "./string-positions.js";

/** Append the search and answer whether the flags contain a given ASCII letter. */
export function hasFlag(b: ObjectStaticBuilders, body: IrInstr[], flags: IrValueId, letter: string): IrValueId {
  const [text, needle, index] = Array.from({ length: 3 }, b.fresh);
  const p = positions(b.fresh, body),
    zero = p.constant(0);
  body.push(
    b.text(letter, text),
    carried(text, needle),
    realmCall("js.object.string-index-of", [flags, needle, zero], index),
  );
  return p.below(p.constant(-1), index);
}

function setIndex(b: ObjectStaticBuilders, regexp: IrValueId, key: IrValueId, value: IrValueId): IrInstr[] {
  const ok = b.fresh();
  return [
    realmCall("js.object.set", [regexp, key, value, regexp], ok),
    statementIf(ok, [], typeError({ ...b, carrier: CARRIER }, "Cannot assign to read only property 'lastIndex'")),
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
  const [value, truncated, positive, limit, index, next, boxed] = Array.from({ length: 7 }, b.fresh);
  const last = getNamed(b, regexp, "lastIndex", value);
  const body: IrInstr[] = [
    ...last.instrs,
    last.get,
    ...truncatedNumber(b, instr, value, truncated),
    ...nonNegative(b, truncated, positive),
    numberConst(Number.MAX_SAFE_INTEGER, limit),
    b.intrinsic(instr, "math.min", [positive, limit], index),
  ];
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
    ...setIndex(b, regexp, last.key, boxed),
  ];
}

/** RegExp.prototype[@@match]'s global loop. Every iteration re-reads exec, including after user callbacks. */
export function globalMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  flags: IrValueId,
  exec: (r: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const body: IrInstr[] = [];
  const u = hasFlag(b, body, flags, "u"),
    v = hasFlag(b, body, flags, "v");
  const [
    unicode,
    zero,
    boxed,
    keyText,
    last,
    array,
    word,
    one,
    match,
    missing,
    hit,
    element,
    text,
    boxedText,
    length,
    empty,
    index,
    key,
    next,
    size,
    any,
  ] = Array.from({ length: 21 }, b.fresh);
  const slot = b.slot("global match count", { kind: "f64" });
  const first = getNamed(b, match, "0", element);
  return [
    ...body,
    { kind: "binary", op: "i32.or", lhs: u, rhs: v, result: unicode, resultType: BOOLEAN },
    numberConst(0, zero),
    b.intrinsic(instr, "js.number.box", [zero], boxed),
    b.text("lastIndex", keyText),
    carried(keyText, last),
    ...setIndex(b, regexp, last, boxed),
    realmCall("js.object.create-array", [zero], array),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    numberConst(1, one),
    writeSlot(slot, zero),
    {
      kind: "while.loop",
      cond: [
        ...exec(match),
        ...b.anyKind(instr, ["null"], match, missing),
        { kind: "unary", op: "i32.eqz", rand: missing, result: hit, resultType: BOOLEAN },
      ],
      condValue: hit,
      body: [
        ...first.instrs,
        first.get,
        ...b.stringOf(instr, element, text),
        carried(text, boxedText),
        readSlot(slot, index),
        ...indexKey(b, index, key),
        realmCall("js.object.define-data", [array, key, boxedText, word]),
        stringLength(text, length),
        { kind: "binary", op: "f64.eq", lhs: length, rhs: zero, result: empty, resultType: BOOLEAN },
        statementIf(empty, advance(b, instr, regexp, subject, unicode)),
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        writeSlot(slot, next),
      ],
      result: null,
      resultType: null,
    },
    readSlot(slot, size),
    { kind: "binary", op: "f64.gt", lhs: size, rhs: zero, result: any, resultType: BOOLEAN },
    b.branch(
      any,
      (r) => [carried(array, r)],
      (r) => [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: r, resultType: CARRIER }],
      result,
      CARRIER,
    ),
  ];
}
