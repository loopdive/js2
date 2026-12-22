// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8395) RegExp.prototype[@@replace] (§22.2.6.11): as the realm's function ({@link regexpSymbolReplace}) and, past its
 * conversions, for String.prototype.replace ({@link replaceMatches}, `dynamic-string-replace.ts`). First the `results`,
 * RegExpExec's answers: one ({@link firstMatch}), or every one of a global RegExp ({@link everyMatch}), all of them
 * before the first replacement. Then each is read, a program's own `exec` having answered it ({@link readMatch}), and
 * replaced: by a function's answer (`regexp-function-replace.ts`) or a template's text (`get-substitution.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { appendAt, createDataElement, emptyArray, getIndex, lengthOfArrayLike } from "./dynamic-array-like.js";
import { INDEX, VALUE, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { nonNegative, truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, operand } from "./dynamic-realm-calls.js";
import { methodAbort, regexpExecution, regexpSymbolMethod } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, STRING, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { templateReplacement } from "./get-substitution.js";
import { functionReplacement } from "./regexp-function-replace.js";
import { eachGlobalMatch, flagsString } from "./regexp-global-match.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { argumentString, holdsLiteral, substringText } from "./string-operands.js";
import { positions, stringLength } from "./string-positions.js";

/** The string S a replacement runs over: its carrier and its length, a Number. */
interface Subject {
  readonly subject: IrValueId;
  readonly length: IrValueId;
}

/** One result of RegExpExec as step 15 reads it, in `subject`. */
export interface ReplaceMatch extends Subject {
  /** « matched, captures… », an Array of its own whose elements are strings, a capture also `undefined`. */
  readonly list: IrValueId;
  /** The Number of elements in `list`. */
  readonly count: IrValueId;
  /** The native string `matched`. */
  readonly matched: IrValueId;
  /** The Number `position`, an integer within the subject. */
  readonly position: IrValueId;
  /** The `groups` property as it was read. */
  readonly groups: IrValueId;
}

/** What replaces a match (step 15.k or 15.l), as the native string `text`. */
export type Replacement = (match: ReplaceMatch, text: IrValueId) => IrInstr[];

const METHOD = "RegExp.prototype[Symbol.replace]";

/** RegExp.prototype[@@replace] as the realm's function: steps 5-6 of `replaceValue`, then {@link replaceMatches}. */
export const regexpSymbolReplace = regexpSymbolMethod("replace", (b, { instr, receiver, args }, subject) => {
  const { value: replaceValue, instrs } = operand(b, instr, args[1]);
  const [functional, replacement] = [b.fresh(), b.fresh()];
  const called: Replacement = b.program.objects.argumentLists
    ? functionReplacement(b, instr, METHOD, replacement)
    : (_, text) => [
        ...methodAbort(b, instr, METHOD)("with a function replacement the program does not spell")(b.fresh()),
        b.text("", text),
      ];
  const template = templateReplacement(b, instr, replacement);
  const byKind: Replacement = (match, text) => [
    b.branch(
      functional,
      (r) => called(match, r),
      (r) => template(match, r),
      text,
      STRING,
    ),
  ];
  return (result) => [
    ...instrs,
    ...b.anyKind(instr, ["function"], replaceValue, functional),
    b.branch(
      functional,
      (r) => [carried(replaceValue, r)],
      (r) => argumentString(b, instr, replaceValue, r),
      replacement,
      CARRIER,
    ),
    ...replaceMatches(b, instr, receiver, subject, byKind)(result),
  ];
});

/** Steps 7-16: the string carrier `subject` with each of `regexp`'s matches in it replaced. */
export const replaceMatches =
  (b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, subject: IrValueId, replacement: Replacement): Arm =>
  (result) => {
    const [flags, results] = [b.fresh(), b.fresh()];
    const exec = regexpExecution(b, instr, regexp, subject);
    const body = flagsString(b, instr, regexp, flags);
    const global = holdsLiteral(b, body, flags, "g");
    return [
      ...body,
      b.branch(
        global,
        everyMatch(b, instr, regexp, subject, flags, exec),
        firstMatch(b, instr, exec),
        results,
        CARRIER,
      ),
      ...splice(b, instr, subject, results, replacement, result),
    ];
  };

/** Steps 9-11 of a global `regexp`: every match of `subject` from lastIndex 0, in one Array, the `results`. */
const everyMatch =
  (b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, subject: IrValueId, flags: IrValueId, exec: Arm): Arm =>
  (results) => {
    const count = b.slot("replace result count", INDEX);
    return [
      ...emptyArray(b, results, count),
      ...eachGlobalMatch(b, instr, regexp, subject, flags, exec, (match) => appendAt(b, count, results, match)),
    ];
  };

/** Step 11 of a RegExp that is not global: one `exec`'s match, in an Array of one element or none, the `results`. */
const firstMatch =
  (b: ObjectStaticBuilders, instr: IrInstr, exec: Arm): Arm =>
  (results) => {
    const [match, missing, zero] = Array.from({ length: 3 }, b.fresh);
    return [
      ...emptyArray(b, results),
      ...exec(match),
      ...b.anyKind(instr, ["null"], match, missing),
      statementIf(missing, [], [numberConst(0, zero), ...createDataElement(b, results, zero, match)]),
    ];
  };

/**
 * Steps 14-16: `subject` with each of the `results` replaced, into `result`. The accumulated string and
 * nextSourcePosition live in slots across the loop. A match that starts before nextSourcePosition is read and its
 * replacement made, but it leaves the string as it is.
 */
function splice(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  subject: IrValueId,
  results: IrValueId,
  replacement: Replacement,
  result: IrValueId,
): IrInstr[] {
  const accumulated = b.slot("replace accumulated result", VALUE);
  const reached = b.slot("replace next source position", INDEX);
  const [zero, count, text, length, rest] = Array.from({ length: 5 }, b.fresh);
  const visit = (index: IrValueId): IrInstr[] => {
    const [answer, inserted, from, ahead, matchLength, next] = Array.from({ length: 6 }, b.fresh);
    const { match, instrs } = readMatch(b, instr, { subject, length }, answer);
    return [
      ...getIndex(b, results, index, answer),
      ...instrs,
      ...replacement(match, inserted),
      readSlot(reached, from),
      { kind: "binary", op: "f64.ge", lhs: match.position, rhs: from, result: ahead, resultType: BOOLEAN },
      statementIf(ahead, [
        ...appendSubject(b, instr, subject, from, match.position, accumulated),
        ...appendText(b, instr, accumulated, inserted),
        stringLength(match.matched, matchLength),
        { kind: "binary", op: "f64.add", lhs: match.position, rhs: matchLength, result: next, resultType: F64 },
        writeSlot(reached, next),
      ]),
    ];
  };
  return [
    numberConst(0, zero),
    ...emptyText(b, accumulated),
    writeSlot(reached, zero),
    b.intrinsic(instr, "js.value.as_string", [subject], text),
    stringLength(text, length),
    ...lengthOfArrayLike(b, instr, results, count).instrs,
    ...indexLoop(b, "replace result index", zero, count, visit),
    readSlot(reached, rest),
    ...appendSubject(b, instr, subject, rest, length, accumulated),
    readSlot(accumulated, result, CARRIER),
  ];
}

/**
 * Step 15.a-j: what a replacement needs of the RegExpExec result `answer`, read in the specification's order. Nothing
 * is assumed of its properties: `length` goes through ToLength, `matched` and the captures through ToString, and
 * `index` through ToIntegerOrInfinity and the clamp to the subject.
 */
function readMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  subject: Subject,
  answer: IrValueId,
): { readonly match: ReplaceMatch; readonly instrs: IrInstr[] } {
  const [size, first, matched, index, whole, start, position, groups, list, one, none, boxed, count] = Array.from(
    { length: 13 },
    b.fresh,
  );
  const read = (name: string, result: IrValueId): IrInstr[] => {
    const named = getNamed(b, answer, name, result);
    return [...named.instrs, named.get];
  };
  const collected = b.slot("replace capture count", INDEX);
  const capture = (at: IrValueId): IrInstr[] => {
    const [value, absent, text] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...getIndex(b, answer, at, value),
      ...b.anyKind(instr, ["undefined"], value, absent),
      b.branch(
        absent,
        (r) => [carried(value, r)],
        (r) => argumentString(b, instr, value, r),
        text,
        CARRIER,
      ),
      ...appendAt(b, collected, list, text),
    ];
  };
  const instrs = [
    ...lengthOfArrayLike(b, instr, answer, size).instrs,
    ...read("0", first),
    ...b.stringOf(instr, first, matched),
    ...read("index", index),
    ...truncatedNumber(b, instr, index, whole),
    ...nonNegative(b, whole, start),
    b.intrinsic(instr, "math.min", [start, subject.length], position),
    ...emptyArray(b, list),
    numberConst(0, none),
    carried(matched, boxed),
    ...createDataElement(b, list, none, boxed),
    numberConst(1, one),
    writeSlot(collected, one),
    ...indexLoop(b, "replace capture index", one, size, capture),
    readSlot(collected, count),
    ...read("groups", groups),
  ];
  return { match: { ...subject, list, count, matched, position, groups }, instrs };
}

/** Append `subject` from the Number `from` to the Number `to`, which it is cut at, to the string in the `output` slot. */
function appendSubject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  subject: IrValueId,
  from: IrValueId,
  to: IrValueId,
  output: number,
): IrInstr[] {
  const body: IrInstr[] = [];
  const p = positions(b.fresh, body);
  const end = p.integer(to);
  const start = p.min(p.integer(from), end);
  const text = b.fresh();
  return [...body, ...substringText(b, instr, subject, start, end, text), ...appendText(b, instr, output, text)];
}
