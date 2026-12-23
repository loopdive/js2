// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8347) RegExp.prototype[@@replace] with a function `replaceValue` (§22.2.6.11 steps 10–16) for a realm RegExp whose
 * protocol is the realm's (`ownProtocol`, `dynamic-regexp-test.ts`), {@link functionReplace}. First the `results`, the
 * realm exec's match Arrays: a non-global RegExp's one exec from `lastIndex` ({@link firstMatch}), a global RegExp's
 * every match from 0 ({@link everyMatch}); the caller's `gated` continuation chooses between the two by the realm's
 * global answer. Then, for each, the replacement is ToString(Call(replaceValue, undefined, « matched, captures…,
 * 𝔽(position), S » plus `groups` where it is not `undefined`)), spliced into the accumulated string after the subject
 * since the previous match's end; the subject's tail closes it ({@link replaceEach}).
 *
 * The exec being the realm's, a result is the realm's Array, and the spec's provisions for a program's own exec are
 * not written: its elements are `matched` and the captures, each a string or `undefined`, so ToString of a capture is
 * the identity; its `index` is the position, already an integer within the subject, so the clamps are not needed; and
 * the results come in match order, each starting at or past the previous match's end (AdvanceStringIndex past an
 * empty one), so step 15.m's `position ≥ nextSourcePosition` always holds and is not tested. The replacer arguments
 * are that element list extended in place (the Array never escapes) with position, S and groups;
 * CreateListFromArrayLike of it is the dispatcher's `argument-list`.
 */
import { IR_CLOSURE_ARGUMENT_LIST } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { appendAt, emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { INDEX, VALUE, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCallWithList, closureCall, getNamed, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, numberConst, statementIf } from "./dynamic-value-types.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { eachGlobalMatch, flagsString } from "./regexp-global-match.js";
import { positions, stringLength } from "./string-positions.js";

/**
 * Steps 10–16 for the realm RegExp `regexp` over the string carrier `subject` (S), with the realm's `exec`, into
 * `result`: `gated` takes the global and the non-global results collector and answers the one the realm's flag
 * answer chooses, after the caller's guards.
 */
export function functionReplace(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  exec: Arm,
  replaceValue: IrValueId,
  gated: (global: Arm, nonGlobal: Arm) => Arm,
  result: IrValueId,
): IrInstr[] {
  const results = b.fresh();
  return [
    ...gated(everyMatch(b, instr, regexp, subject, exec), firstMatch(b, instr, exec))(results),
    ...replaceEach(b, instr, replaceValue, subject, results, result),
  ];
}

/** Steps 10–11 of a global `regexp`: every match of `subject` from lastIndex 0, in one Array, the `results`. */
const everyMatch =
  (b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, subject: IrValueId, exec: Arm): Arm =>
  (results) => {
    const flags = b.fresh();
    const count = b.slot("replace result count", INDEX);
    return [
      ...flagsString(b, instr, regexp, flags),
      ...emptyArray(b, results, count),
      ...eachGlobalMatch(b, instr, regexp, subject, flags, exec, (match) => appendAt(b, count, results, match)),
    ];
  };

/** Step 11 of a non-global `regexp`: its one `exec` from lastIndex, in an Array of one element or none, the `results`. */
const firstMatch =
  (b: ObjectStaticBuilders, instr: IrInstr, exec: Arm): Arm =>
  (results) => {
    const [match, missing, zero] = Array.from({ length: 3 }, b.fresh);
    return [
      ...emptyArray(b, results),
      ...exec(match),
      ...b.anyKind(instr, ["null"], match, missing),
      statementIf(missing, [], [numberConst(0, zero), createIndex(results, zero, match)]),
    ];
  };

/**
 * Steps 14–16: the string carrier `subject` (S) with each of the `results` replaced by `replaceValue`'s answer, into
 * `result`. The accumulated string and nextSourcePosition live in slots across the loop.
 */
function replaceEach(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  replaceValue: IrValueId,
  subject: IrValueId,
  results: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const accumulated = b.slot("replace accumulated result", VALUE);
  const reached = b.slot("replace next source position", INDEX);
  const [zero, count, text, length, from] = Array.from({ length: 5 }, b.fresh);
  const visit = (index: IrValueId): IrInstr[] => {
    const match = b.fresh();
    return [
      getIndex(results, index, match),
      ...replaceMatch(b, instr, replaceValue, subject, match, accumulated, reached),
    ];
  };
  return [
    numberConst(0, zero),
    ...emptyText(b, accumulated),
    writeSlot(reached, zero),
    ...lengthOfArrayLike(b, instr, results, count).instrs,
    ...indexLoop(b, "replace result index", zero, count, visit),
    b.intrinsic(instr, "js.value.as_string", [subject], text),
    stringLength(text, length),
    readSlot(reached, from),
    ...appendSubstring(b, instr, subject, from, length, accumulated),
    readSlot(accumulated, result, CARRIER),
  ];
}

/**
 * Step 15 for one `match`: `matched`, its `position`, the call of `replaceValue` over the replacer arguments and
 * ToString of its answer; then the subject from nextSourcePosition (`reached`) to the match and the replacement join
 * the `accumulated` string, and nextSourcePosition moves past the match.
 */
function replaceMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  replaceValue: IrValueId,
  subject: IrValueId,
  match: IrValueId,
  accumulated: number,
  reached: number,
): IrInstr[] {
  const [element, matched, boxed, position, groups, self, answer, replacement, from, matchLength, next] = Array.from(
    { length: 11 },
    b.fresh,
  );
  const first = getNamed(b, match, "0", element);
  const index = getNamed(b, match, "index", boxed);
  const named = getNamed(b, match, "groups", groups);
  return [
    ...first.instrs,
    first.get,
    ...b.stringOf(instr, element, matched),
    ...index.instrs,
    index.get,
    ...b.toNumber(instr, boxed, position),
    ...named.instrs,
    named.get,
    b.intrinsic(instr, "js.value.undefined", [], self),
    ...callbackCallWithList(
      b,
      instr,
      "String.prototype.replace",
      replaceValue,
      self,
      (list) => replacerArguments(b, instr, match, boxed, subject, groups, list),
      answer,
    ),
    ...b.stringOf(instr, answer, replacement),
    readSlot(reached, from),
    ...appendSubstring(b, instr, subject, from, position, accumulated),
    ...appendText(b, instr, accumulated, replacement),
    stringLength(matched, matchLength),
    { kind: "binary", op: "f64.add", lhs: position, rhs: matchLength, result: next, resultType: F64 },
    writeSlot(reached, next),
  ];
}

/**
 * Step 15.j's replacerArgs as the list the dispatcher's `argument-list` builds (CreateListFromArrayLike) into `list`:
 * the `match` Array's elements, « matched, captures… », extended with the boxed `position`, `subject` and, where it is
 * not `undefined`, `groups`.
 */
function replacerArguments(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  match: IrValueId,
  position: IrValueId,
  subject: IrValueId,
  groups: IrValueId,
  list: IrValueId,
): IrInstr[] {
  const [length, absent, count] = Array.from({ length: 3 }, b.fresh);
  const next = b.slot("replace argument count", INDEX);
  return [
    ...lengthOfArrayLike(b, instr, match, length).instrs,
    writeSlot(next, length),
    ...appendAt(b, next, match, position),
    ...appendAt(b, next, match, subject),
    ...b.anyKind(instr, ["undefined"], groups, absent),
    statementIf(absent, [], appendAt(b, next, match, groups)),
    readSlot(next, count),
    closureCall(IR_CLOSURE_ARGUMENT_LIST, [match, count], list),
  ];
}

/** Append the substring of the string carrier `subject` from the Number `from` to the Number `to` to the `output` slot. */
function appendSubstring(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  subject: IrValueId,
  from: IrValueId,
  to: IrValueId,
  output: number,
): IrInstr[] {
  const body: IrInstr[] = [];
  const p = positions(b.fresh, body);
  const [start, end] = [p.integer(from), p.integer(to)];
  const [part, text] = [b.fresh(), b.fresh()];
  return [
    ...body,
    realmCall("js.object.string-substring", [subject, start, end], part),
    b.intrinsic(instr, "js.value.as_string", [part], text),
    ...appendText(b, instr, output, text),
  ];
}
