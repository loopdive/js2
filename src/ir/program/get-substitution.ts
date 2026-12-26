// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8395) GetSubstitution (§22.1.3.19.1) over a match whose captures are values: what a program's own `exec` answered.
 * The realm's matcher expands a template over its own capture positions in one buffer instead
 * (`realm-regexp-replace.ts`), which such a result does not have.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayLikeObject } from "./dynamic-array-like.js";
import { POSITION, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import type { ReplaceMatch, Replacement, Subject } from "./regexp-symbol-replace.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { codeUnitAt, indexOfLiteral, substringText } from "./string-operands.js";
import { positions, type Positions } from "./string-positions.js";

/** The match a template is read against: a RegExp's, or (#8429) a string search's, which has no captures. */
export interface SubstitutionMatch extends Subject, Pick<ReplaceMatch, "matched" | "position"> {
  readonly captures?: Captures;
}

interface Captures extends Pick<ReplaceMatch, "list" | "count"> {
  /** The named captures as an object, or `undefined` where `unnamed` holds. */
  readonly groups: IrValueId;
  readonly unnamed: IrValueId;
}

/** The `$` of the template at the i32 `dollar`, read against `match`; the slot `reached` holds the i32 to read on from. */
interface Reference {
  readonly template: IrValueId;
  /** The template as a native string. */
  readonly units: IrValueId;
  readonly dollar: IrValueId;
  readonly reached: number;
  readonly match: SubstitutionMatch;
}

/** The replacement a string `replaceValue` gives: GetSubstitution of the string carrier `template`. */
export const templateReplacement =
  (b: ObjectStaticBuilders, instr: IrInstr, template: IrValueId): Replacement =>
  (match, text) => {
    const [unnamed, groups] = [b.fresh(), b.fresh()];
    return [
      ...b.anyKind(instr, ["undefined"], match.groups, unnamed),
      // The named captures become an object before any of the template is read (§22.2.6.11 step 15.l.i).
      b.branch(unnamed, (r) => [carried(match.groups, r)], groupsObject(b, instr, match.groups), groups, CARRIER),
      ...substitution(b, instr, template, { ...match, captures: { ...match, groups, unnamed } }, text),
    ];
  };

/** GetSubstitution of the string carrier `template` against `match`, the native string `text`. */
export function substitution(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  template: IrValueId,
  match: SubstitutionMatch,
  text: IrValueId,
): IrInstr[] {
  const [units, from, literal, piece, rest, tail, expanded] = Array.from({ length: 7 }, b.fresh);
  const output = b.slot("substitution result", VALUE);
  const reached = b.slot("substitution template position", POSITION);
  const start: IrInstr[] = [b.intrinsic(instr, "js.value.as_string", [template], units)];
  const [search, end]: IrInstr[][] = [[], []];
  const zero = positions(b.fresh, start).constant(0);
  const dollar = indexOfLiteral(b, search, template, "$", from);
  const p = positions(b.fresh, search);
  const found = p.below(p.constant(-1), dollar);
  const length = positions(b.fresh, end).length(units);
  return [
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
        ...referenceText(b, instr, { template, units, dollar, reached, match })(piece),
        ...appendText(b, instr, output, piece),
      ],
      result: null,
      resultType: null,
    },
    readSlot(reached, rest, I32),
    ...end,
    ...substringText(b, instr, template, rest, length, tail),
    ...appendText(b, instr, output, tail),
    readSlot(output, expanded, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [expanded], text),
  ];
}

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
  const { template, units, dollar, match } = at;
  const { captures } = match;
  const itself = readOn(b, at, 1, (r) => [b.text("$", r)]);
  const references: [unit: string, text: Arm][] = [
    ["$", readOn(b, at, 2, (r) => [b.text("$", r)])],
    ["&", readOn(b, at, 2, nativeText(b, instr, match.matched))],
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
  ];
  if (captures !== undefined)
    references.push([
      "<",
      (r) => [b.branch(captures.unnamed, itself, namedCapture(b, instr, at, captures, itself), r, STRING)],
    ]);
  return (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const unit = codeUnitAt(b, body, units, p.add(dollar, p.constant(1)));
    const tests = references.map(([char, text]) => [p.inRange(unit, char.charCodeAt(0), 1), text] as const);
    const chain = tests.reduceRight<Arm>(
      (otherwise, [same, text]) =>
        (r) => [b.branch(same, text, otherwise, r, STRING)],
      captures === undefined ? itself : numberedCapture(b, instr, at, captures, unit, itself),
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
    match: SubstitutionMatch,
    range: (p: Positions, position: IrValueId, length: IrValueId) => readonly [start: IrValueId, end: IrValueId],
  ): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const [start, end] = range(p, p.integer(match.position), p.integer(match.length));
    return [...body, ...substringText(b, instr, match.subject, start, end, result)];
  };

/** The native string `text` as an arm's own value. */
export const nativeText =
  (b: ObjectStaticBuilders, instr: IrInstr, text: IrValueId): Arm =>
  (result) => {
    const value = b.fresh();
    return [carried(text, value), b.intrinsic(instr, "js.value.as_string", [value], result)];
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
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    at: Reference,
    { list, count: captured }: Captures,
    unit: IrValueId,
    itself: Arm,
  ): Arm =>
  (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const count = p.integer(captured);
    const zero = p.constant(ZERO);
    const first = p.sub(unit, zero);
    const second = codeUnitAt(b, body, at.units, p.add(at.dollar, p.constant(2)));
    const both = p.add(p.times(first, p.constant(DIGITS)), p.sub(second, zero));
    const twoDigits = p.both(p.inRange(second, ZERO, DIGITS), p.below(both, count));
    const index = p.select(twoDigits, both, first);
    const next = p.add(at.dollar, p.select(twoDigits, p.constant(3), p.constant(2)));
    const named = p.both(p.inRange(unit, ZERO, DIGITS), p.both(p.below(p.constant(0), index), p.below(index, count)));
    const text: Arm = (r) => {
      const read: IrInstr[] = [];
      const [number, value] = [positions(b.fresh, read).asNumber(index), b.fresh()];
      return [
        writeSlot(at.reached, next),
        ...read,
        ...getIndex(b, list, number, value),
        ...captureText(b, instr, value, r),
      ];
    };
    return [...body, b.branch(named, text, itself, result, STRING)];
  };

/** `$<name>` of a match with named captures: Get(groups, name), or `itself` where no `>` closes the name. */
const namedCapture =
  (b: ObjectStaticBuilders, instr: IrInstr, at: Reference, { groups }: Captures, itself: Arm): Arm =>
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
        objectOperation(b, "get", [groups, name, groups], value),
        ...captureText(b, instr, value, r),
      ];
    };
    return [...body, b.branch(closed, text, itself, result, STRING)];
  };
