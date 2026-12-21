// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { getNamed, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import { positions, stringLength } from "./string-positions.js";
import { holdsLiteral } from "./string-operands.js";
import { advanceIndex, setLastIndex } from "./regexp-global-match.js";
import { observableExec } from "./dynamic-regexp-test.js";

/** A species constructor may expose the matcher. Every Set, Get and RegExpExec is observable. */
export function observableSplit(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  reg: IrValueId,
  text: IrValueId,
  subject: IrValueId,
  flags: IrValueId,
  count: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const { instr } = call;
  const body: IrInstr[] = [];
  const u = holdsLiteral(b, body, flags, "u"),
    v = holdsLiteral(b, body, flags, "v");
  const [unicode, zero, one, word, array, size, bits, signed, negative, modulus, limit, keyText, last, empty, allowed] =
    Array.from({ length: 15 }, b.fresh);
  const slot = (name: string) => b.slot("split " + name, { kind: "f64" });
  const out = slot("length"),
    start = slot("start"),
    scan = slot("cursor"),
    capture = slot("capture");
  const exec = observableExec(b, call, reg, subject);
  const append = (value: IrValueId): IrInstr[] => {
    const [i, key, next] = Array.from({ length: 3 }, b.fresh);
    return [
      readSlot(out, i),
      ...indexKey(b, i, key),
      realmCall("js.object.define-data", [array, key, value, word]),
      { kind: "binary", op: "f64.add", lhs: i, rhs: one, result: next, resultType: F64 },
      writeSlot(out, next),
    ];
  };
  const slice = (end: IrValueId): IrInstr[] => {
    const [from, piece] = [b.fresh(), b.fresh()];
    const code: IrInstr[] = [readSlot(start, from)];
    const p = positions(b.fresh, code);
    const a = p.integer(from),
      z = p.integer(end);
    return [...code, realmCall("js.object.string-substring", [subject, a, z], piece), ...append(piece)];
  };
  const [
    m,
    miss,
    q,
    boxed,
    idx,
    trunc,
    positive,
    end,
    prev,
    stalled,
    len,
    k,
    key,
    value,
    next,
    more,
    room,
    run,
    tail,
    emptyMatch,
    emptyMiss,
  ] = Array.from({ length: 21 }, b.fresh);
  const index = getNamed(b, reg, "lastIndex", idx);
  const available = (r: IrValueId): IrInstr[] => {
    const i = b.fresh();
    return [readSlot(out, i), { kind: "binary", op: "f64.lt", lhs: i, rhs: limit, result: r, resultType: BOOLEAN }];
  };
  const condition = (cursor: typeof scan, i: IrValueId, bound: IrValueId, cond: IrValueId): IrInstr[] => {
    const [space, less] = [b.fresh(), b.fresh()];
    return [
      ...available(space),
      readSlot(cursor, i),
      { kind: "binary", op: "f64.lt", lhs: i, rhs: bound, result: less, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: space, rhs: less, result: cond, resultType: BOOLEAN },
    ];
  };
  const advance = (): IrInstr[] => {
    const to = b.fresh();
    return [...advanceIndex(b, subject, unicode, q, to), writeSlot(scan, to)];
  };
  // Do not read length or another capture once the output reaches the limit.
  const take: IrInstr[] = [
    ...slice(q),
    writeSlot(start, end),
    writeSlot(scan, end),
    ...available(room),
    statementIf(room, [
      ...lengthOfArrayLike(b, instr, m, len).instrs,
      writeSlot(capture, one),
      {
        kind: "while.loop",
        cond: condition(capture, k, len, more),
        condValue: more,
        body: [
          ...indexKey(b, k, key),
          realmCall("js.object.get", [m, key, m], value),
          ...append(value),
          { kind: "binary", op: "f64.add", lhs: k, rhs: one, result: next, resultType: F64 },
          writeSlot(capture, next),
        ],
        result: null,
        resultType: null,
      },
    ]),
  ];
  const nonempty: IrInstr[] = [
    writeSlot(start, zero),
    writeSlot(scan, zero),
    {
      kind: "while.loop",
      cond: condition(scan, q, size, run),
      condValue: run,
      body: [
        b.intrinsic(instr, "js.number.box", [q], boxed),
        ...setLastIndex(b, reg, last, boxed),
        ...exec(m),
        ...b.anyKind(instr, ["null"], m, miss),
        statementIf(miss, advance(), [
          ...index.instrs,
          index.get,
          ...truncatedNumber(b, instr, idx, trunc),
          ...nonNegative(b, trunc, positive),
          b.intrinsic(instr, "math.min", [positive, size], end),
          readSlot(start, prev),
          { kind: "binary", op: "f64.eq", lhs: end, rhs: prev, result: stalled, resultType: BOOLEAN },
          statementIf(stalled, advance(), take),
        ]),
      ],
      result: null,
      resultType: null,
    },
    ...available(tail),
    statementIf(tail, slice(size)),
  ];
  return [
    ...body,
    { kind: "binary", op: "i32.or", lhs: u, rhs: v, result: unicode, resultType: BOOLEAN },
    numberConst(0, zero),
    numberConst(1, one),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    stringLength(text, size),
    // The IR conversion to f64 reads signed bits. Restore the high half of Uint32.
    b.intrinsic(instr, "js.to_uint32", [count], bits),
    { kind: "unary", op: "f64.convert_i32_s", rand: bits, result: signed, resultType: F64 },
    { kind: "binary", op: "f64.lt", lhs: signed, rhs: zero, result: negative, resultType: BOOLEAN },
    b.branch(
      negative,
      (r) => [
        numberConst(4294967296, modulus),
        { kind: "binary", op: "f64.add", lhs: signed, rhs: modulus, result: r, resultType: F64 },
      ],
      (r) => [{ kind: "binary", op: "f64.add", lhs: signed, rhs: zero, result: r, resultType: F64 }],
      limit,
      F64,
    ),
    realmCall("js.object.create-array", [zero], array),
    writeSlot(out, zero),
    b.text("lastIndex", keyText),
    carried(keyText, last),
    ...available(allowed),
    statementIf(allowed, [
      { kind: "binary", op: "f64.eq", lhs: size, rhs: zero, result: empty, resultType: BOOLEAN },
      statementIf(
        empty,
        [
          ...exec(emptyMatch),
          ...b.anyKind(instr, ["null"], emptyMatch, emptyMiss),
          statementIf(emptyMiss, append(subject)),
        ],
        nonempty,
      ),
    ]),
    carried(array, result),
  ];
}
