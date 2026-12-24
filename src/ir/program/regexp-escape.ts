// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8847) §22.2.5.1 RegExp.escape: the argument, a string, with every character a pattern could read as syntax escaped
 * (EncodeForRegExpEscape, §22.2.5.1.1). One pass writes the code units into a buffer.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { INDEX, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, I32, carried, numberConst, numberOf, statementIf } from "./dynamic-value-types.js";
import { stringLength, positions, type Positions } from "./string-positions.js";
import { LEADING_SURROGATE, SURROGATE_COUNT, TRAILING_SURROGATE, codeUnitAt } from "./string-operands.js";

const [PLAIN, HEX] = [" ", "x"];
/**
 * What an ASCII code unit becomes, by its code: {@link PLAIN} itself, {@link HEX} a `\xHH`, any other character that
 * character after a backslash. A read past the table's end answers 0: itself.
 */
const ESCAPES = Array.from({ length: 0x7f }, (_, code) => {
  const unit = String.fromCharCode(code);
  if ("^$\\.*+?()[]{}|/".includes(unit)) return unit;
  const control = "\t\n\v\f\r".indexOf(unit);
  if (control >= 0) return "tnvfr"[control]!;
  return " ,-=<>#&!%:;@~'`\"".includes(unit) ? HEX : PLAIN;
}).join("");
/** The WhiteSpace and LineTerminator code units past ASCII, as `[first, count]`. */
const WIDE_SPACES: readonly (readonly [number, number])[] = [
  [0xa0, 1],
  [0x1680, 1],
  [0x2000, 11],
  [0x2028, 2],
  [0x202f, 1],
  [0x205f, 1],
  [0x3000, 1],
  [0xfeff, 1],
];
/** DecimalDigit and AsciiLetter: escaped as the first character, so that nothing before the pattern reads them on. */
const LEADING: readonly (readonly [string, number])[] = [
  ["0", 10],
  ["A", 26],
  ["a", 26],
];
const LONGEST_ESCAPE = "\\uHHHH".length;
const codeOf = (char: string): number => char.charCodeAt(0);

/** The argument where it is a string, else a TypeError. */
export function regexpEscape(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args } = call;
  const refused = (r: IrValueId) => typeErrorAnswer(b, instr, "RegExp.escape requires a string", r);
  const argument = args[0];
  if (argument === undefined) return refused(result);
  return b.kindChain(
    instr,
    argument,
    result,
    (kind, r) => (kind === "string" ? escaped(b, instr, argument, r) : refused(r)),
    b.kinds.kindsOf(argument),
    CARRIER,
  );
}

function escaped(b: ObjectStaticBuilders, instr: IrInstr, text: IrValueId, result: IrValueId): IrInstr[] {
  const [subject, length, longest, capacity, buffer, zero, table, escapes, end] = Array.from({ length: 9 }, b.fresh);
  const written = b.slot("RegExp.escape position", INDEX);
  const finish: IrInstr[] = [];
  const p = positions(b.fresh, finish);
  finish.push(readSlot(written, end));
  finish.push(realmCall("js.object.string-substring", [buffer, p.constant(0), p.integer(end)], result));
  return [
    b.intrinsic(instr, "js.value.as_string", [text], subject),
    stringLength(subject, length),
    numberConst(LONGEST_ESCAPE, longest),
    numberOf("f64.mul", length, longest, capacity),
    realmCall("js.object.string-buffer", [capacity], buffer),
    b.text(ESCAPES, table),
    carried(table, escapes),
    numberConst(0, zero),
    writeSlot(written, zero),
    ...indexLoop(b, "RegExp.escape index", zero, length, (index) =>
      escapedUnit(b, { text, escapes, buffer, written }, index),
    ),
    ...finish,
  ];
}

interface Escaping {
  readonly text: IrValueId;
  readonly escapes: IrValueId;
  readonly buffer: IrValueId;
  readonly written: number;
}

/** Append what the code unit at `index` becomes. */
function escapedUnit(
  b: ObjectStaticBuilders,
  { text, escapes, buffer, written }: Escaping,
  index: IrValueId,
): IrInstr[] {
  const body: IrInstr[] = [];
  const p = positions(b.fresh, body);
  const at = p.integer(index);
  const unit = codeUnitAt(b, body, text, at);
  const append = (unitsOf: (q: Positions, instrs: IrInstr[]) => readonly IrValueId[]): IrInstr[] => {
    const instrs: IrInstr[] = [];
    const q = positions(b.fresh, instrs);
    const [start, one] = [b.fresh(), b.fresh()];
    let cursor = start;
    instrs.push(readSlot(written, start), numberConst(1, one));
    for (const value of unitsOf(q, instrs)) {
      const next = b.fresh();
      instrs.push(realmCall("js.object.string-buffer-put", [buffer, cursor, q.asNumber(value)]));
      instrs.push(numberOf("f64.add", cursor, one, next));
      cursor = next;
    }
    instrs.push(writeSlot(written, cursor));
    return instrs;
  };
  /** The hexadecimal digit of the unit at the bit `shift`, as a number. */
  const hexDigit = (shift: number, instrs: IrInstr[]): IrValueId => {
    const q = positions(b.fresh, instrs);
    const [shifted, bits] = [b.fresh(), q.constant(shift)];
    instrs.push({ kind: "binary", op: "js.shr_u", lhs: unit, rhs: bits, result: shifted, resultType: I32 });
    const digit = b.fresh();
    instrs.push({ kind: "binary", op: "i32.and", lhs: shifted, rhs: q.constant(15), result: digit, resultType: I32 });
    return digit;
  };
  const hex = (letter: string, digits: number): IrInstr[] =>
    append((q, instrs) => {
      const values = Array.from({ length: digits }, (_, place) => {
        const digit = hexDigit(4 * (digits - 1 - place), instrs);
        return q.add(
          digit,
          q.select(q.below(digit, q.constant(10)), q.constant(codeOf("0")), q.constant(codeOf("a") - 10)),
        );
      });
      return [q.constant(codeOf("\\")), q.constant(codeOf(letter)), ...values];
    });
  const count = (conditions: readonly IrValueId[]): IrValueId => conditions.reduce((sum, held) => p.add(sum, held));
  const mark = codeUnitAt(b, body, escapes, unit);
  const before = codeUnitAt(b, body, text, p.sub(at, p.constant(1)));
  const after = codeUnitAt(b, body, text, p.add(at, p.constant(1)));
  // `below(a, b)` of two truth values: b holds and a does not.
  const lone = [
    p.below(p.inRange(after, TRAILING_SURROGATE, SURROGATE_COUNT), p.inRange(unit, LEADING_SURROGATE, SURROGATE_COUNT)),
    p.below(
      p.inRange(before, LEADING_SURROGATE, SURROGATE_COUNT),
      p.inRange(unit, TRAILING_SURROGATE, SURROGATE_COUNT),
    ),
  ];
  const leading = p.both(
    p.below(at, p.constant(1)),
    count(LEADING.map(([first, span]) => p.inRange(unit, codeOf(first), span))),
  );
  const spaces = WIDE_SPACES.map(([first, span]) => p.inRange(unit, first, span));
  const encoded = p.below(p.constant(0), count([...lone, leading, ...spaces, p.inRange(mark, codeOf(HEX), 1)]));
  const wide = p.below(p.constant(0xff), unit);
  // The table's space, its lowest character, and a 0 past its end leave the unit as it is.
  const quoted = p.below(p.constant(codeOf(PLAIN)), mark);
  return [
    ...body,
    statementIf(
      encoded,
      [statementIf(wide, hex("u", 4), hex("x", 2))],
      [
        statementIf(
          quoted,
          append((q) => [q.constant(codeOf("\\")), mark]),
          append(() => [unit]),
        ),
      ],
    ),
  ];
}
