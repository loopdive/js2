// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8395) GetSubstitution (§22.1.3.19.1) over a match whose captures are values: what a program's own `exec` answered.
 * The realm's matcher expands a template over its own capture positions in one buffer instead
 * (`realm-regexp-replace.ts`), which such a result does not have.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayLikeObject } from "./dynamic-array-like.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import type { ReplaceMatch, Replacement } from "./regexp-symbol-replace.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { codeUnitAt, indexOfLiteral, substringText } from "./string-operands.js";
import { positions, type Positions } from "./string-positions.js";

/** The `$` of the template at the i32 `dollar`, read against `match`; the slot `reached` holds the i32 to read on from. */
interface Reference {
  readonly template: IrValueId;
  readonly dollar: IrValueId;
  readonly reached: number;
  readonly match: ReplaceMatch;
  /** The named captures as an object, or `undefined` where `unnamed` holds. */
  readonly groups: IrValueId;
  readonly unnamed: IrValueId;
}

/** The replacement a string `replaceValue` gives: GetSubstitution of the string carrier `template`. */
export const templateReplacement =
  (b: ObjectStaticBuilders, instr: IrInstr, template: IrValueId): Replacement =>
  (match, text) => {
    const [unnamed, groups, from, literal, piece, rest, whole, tail, expanded] = Array.from({ length: 9 }, b.fresh);
    const output = b.slot("substitution result", VALUE);
    const reached = b.slot("substitution template position", { kind: "i32" });
    const [start, search, end]: IrInstr[][] = [[], [], []];
    const zero = positions(b.fresh, start).constant(0);
    const dollar = indexOfLiteral(b, search, template, "$", from);
    const p = positions(b.fresh, search);
    const found = p.below(p.constant(-1), dollar);
    const length = positions(b.fresh, end).length(whole);
    return [
      ...b.anyKind(instr, ["undefined"], match.groups, unnamed),
      // The named captures become an object before any of the template is read (§22.2.6.11 step 15.l.i).
      b.branch(unnamed, (r) => [carried(match.groups, r)], groupsObject(b, instr, match.groups), groups, CARRIER),
      ...emptyText(b, output),
      ...start,
      writeSlot(reached, zero),
      {
        kind: "while.loop",
        cond: [readSlot(reached, from, I32), ...search],
        condValue: found,
        body: [
          ...substringText(b, instr, template, from, dollar, literal),
          ...appendText(b, instr, output, literal),
          ...referenceText(b, instr, { template, dollar, reached, match, groups, unnamed })(piece),
          ...appendText(b, instr, output, piece),
        ],
        result: null,
        resultType: null,
      },
      readSlot(reached, rest, I32),
      b.intrinsic(instr, "js.value.as_string", [template], whole),
      ...end,
      ...substringText(b, instr, template, rest, length, tail),
      ...appendText(b, instr, output, tail),
      readSlot(output, expanded, CARRIER),
      b.intrinsic(instr, "js.value.as_string", [expanded], text),
    ];
  };

const groupsObject =
  (b: ObjectStaticBuilders, instr: IrInstr, groups: IrValueId): Arm =>
  (result) => {
    const kinds = b.kinds.kindsOf(groups).filter((kind) => kind !== "undefined");
    return arrayLikeObject(b, instr, groups, kinds, "ToObject of a RegExp match's groups", undefined, result);
  };

/**
 * What the reference `at` stands for: `$$` a `$`, `$&` the match, `` $` `` and `$'` the subject before and after it, `$n`
 * and `$nn` a capture, `$<name>` a named one. A `$` that begins none of them is itself, and what follows it is read on
 * as text.
 */
function referenceText(b: ObjectStaticBuilders, instr: IrInstr, at: Reference): Arm {
  const { template, dollar, match, unnamed } = at;
  const itself = readOn(b, at, 1, (r) => [b.text("$", r)]);
  const references: readonly (readonly [unit: string, text: Arm])[] = [
    ["$", readOn(b, at, 2, (r) => [b.text("$", r)])],
    [
      "&",
      readOn(
        b,
        at,
        2,
        listText(b, instr, match, (p) => p.constant(0)),
      ),
    ],
    [
      "`",
      readOn(
        b,
        at,
        2,
        subjectText(b, instr, match, (p, position) => [p.constant(0), position]),
      ),
    ],
    [
      "'",
      readOn(
        b,
        at,
        2,
        subjectText(b, instr, match, (p, position, length) => [
          p.min(p.add(position, p.length(match.matched)), length),
          length,
        ]),
      ),
    ],
    ["<", (r) => [b.branch(unnamed, itself, namedCapture(b, instr, at, itself), r, STRING)]],
  ];
  return (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const unit = codeUnitAt(b, body, template, p.add(dollar, p.constant(1)));
    const tests = references.map(([char, text]) => [p.inRange(unit, char.charCodeAt(0), 1), text] as const);
    const chain = tests.reduceRight<Arm>(
      (otherwise, [same, text]) =>
        (r) => [b.branch(same, text, otherwise, r, STRING)],
      numberedCapture(b, instr, at, unit, itself),
    );
    return [...body, ...chain(result)];
  };
}

/** `text`, with the template read on `width` units after the `$`. */
const readOn =
  (b: ObjectStaticBuilders, { dollar, reached }: Reference, width: number, text: Arm): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const next = p.add(dollar, p.constant(width));
    return [...body, writeSlot(reached, next), ...text(result)];
  };

/** The part of the subject `range` gives from the match's position and the subject's length. */
const subjectText =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    match: ReplaceMatch,
    range: (p: Positions, position: IrValueId, length: IrValueId) => readonly [start: IrValueId, end: IrValueId],
  ): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const [start, end] = range(p, p.integer(match.position), p.integer(match.length));
    return [...body, ...substringText(b, instr, match.subject, start, end, result)];
  };

/** The element of « matched, captures… » at the i32 `index` gives, empty where that capture is `undefined`. */
const listText =
  (b: ObjectStaticBuilders, instr: IrInstr, match: ReplaceMatch, index: (p: Positions) => IrValueId): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const [at, value] = [p.asNumber(index(p)), b.fresh()];
    return [...body, ...getIndex(b, match.list, at, value), ...captureText(b, instr, value, result)];
  };

/** ToString(`capture`) into `result`, empty for `undefined`. */
function captureText(b: ObjectStaticBuilders, instr: IrInstr, capture: IrValueId, result: IrValueId): IrInstr[] {
  const absent = b.fresh();
  return [
    ...b.anyKind(instr, ["undefined"], capture, absent),
    b.branch(
      absent,
      (r) => [b.text("", r)],
      (r) => b.stringOf(instr, capture, r),
      result,
      STRING,
    ),
  ];
}

const [ZERO, DIGITS] = ["0".charCodeAt(0), 10];

/**
 * `$n` / `$nn` where the i32 `unit` after the `$` is a digit: the capture both digits name where the match has that many,
 * else the one the first names. `itself` where it is no digit or names no capture.
 */
const numberedCapture =
  (b: ObjectStaticBuilders, instr: IrInstr, at: Reference, unit: IrValueId, itself: Arm): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const count = p.integer(at.match.count);
    const zero = p.constant(ZERO);
    const first = p.sub(unit, zero);
    const second = codeUnitAt(b, body, at.template, p.add(at.dollar, p.constant(2)));
    const both = p.add(p.times(first, p.constant(DIGITS)), p.sub(second, zero));
    const twoDigits = p.both(p.inRange(second, ZERO, DIGITS), p.below(both, count));
    const index = p.select(twoDigits, both, first);
    const next = p.add(at.dollar, p.select(twoDigits, p.constant(3), p.constant(2)));
    const named = p.both(p.inRange(unit, ZERO, DIGITS), p.both(p.below(p.constant(0), index), p.below(index, count)));
    const text: Arm = (r) => [writeSlot(at.reached, next), ...listText(b, instr, at.match, () => index)(r)];
    return [...body, b.branch(named, text, itself, result, STRING)];
  };

/** `$<name>` of a match with named captures: Get(groups, name), or `itself` where no `>` closes the name. */
const namedCapture =
  (b: ObjectStaticBuilders, instr: IrInstr, at: Reference, itself: Arm): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const start = p.add(at.dollar, p.constant(2));
    const close = indexOfLiteral(b, body, at.template, ">", start);
    const closed = p.below(p.constant(-1), close);
    const next = p.add(close, p.constant(1));
    const text: Arm = (r) => {
      const [name, value] = [b.fresh(), b.fresh()];
      return [
        writeSlot(at.reached, next),
        realmCall("js.object.string-substring", [at.template, start, close], name),
        realmCall("js.object.get", [at.groups, name, at.groups], value),
        ...captureText(b, instr, value, r),
      ];
    };
    return [...body, b.branch(closed, text, itself, result, STRING)];
  };
