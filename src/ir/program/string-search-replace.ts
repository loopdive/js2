// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * String.prototype.replace and replaceAll with a search value that is no RegExp: (#7931) the first occurrence of
 * ToString(searchValue) in ToString(this) (§22.1.3.19 steps 3-13, {@link replaceFirst}) or (#8429) every one
 * (§22.1.3.20 steps 3-16, {@link replaceEvery}) gives way to the replacement function's answer to (matched, position,
 * string), else to GetSubstitution of the template.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { POSITION, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall } from "./dynamic-realm-calls.js";
import { type Arm, I32 } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { substitution } from "./get-substitution.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { argumentText, holdsLiteral, substringText } from "./string-operands.js";
import { positions, stringLength } from "./string-positions.js";

/** ToString(this) and ToString(searchValue), each as a native string and as the carrier the realm's callables take. */
interface Search {
  readonly text: IrValueId;
  readonly subject: IrValueId;
  readonly needleText: IrValueId;
  readonly needle: IrValueId;
  readonly instrs: readonly IrInstr[];
}

/** What replaces the match at the i32 `position`, into the native string `text`. */
type Replacement = (position: IrValueId, text: IrValueId) => IrInstr[];

/** The string with the occurrences it finds replaced. */
type Splice = (b: ObjectStaticBuilders, instr: IrInstr, search: Search, replacement: Replacement) => Arm;

/** The method that replaces what `splice` finds, by the replacement function's answer or by the template. */
const replacing =
  (splice: Splice) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, method: string, result: IrValueId): IrInstr[] => {
    const { instr } = call;
    const search = searchOf(b, call);
    const templated: Arm = (r) => {
      const { instrs, replacement } = templateOf(b, call, search);
      return [...instrs, ...splice(b, instr, search, replacement)(r)];
    };
    const functional = (callback: IrValueId): Arm =>
      splice(b, instr, search, calledAnswer(b, instr, method, callback, search));
    return [...search.instrs, ...byReplacement(b, call, functional, templated, result)];
  };

/** §22.1.3.19 steps 7-13. */
const firstMatch: Splice = (b, instr, search, replacement) => (result) => {
  const body: IrInstr[] = [];
  const p = positions(b.fresh, body);
  const zero = p.constant(0);
  const position = b.fresh();
  body.push(realmCall("js.object.string-index-of", [search.subject, search.needle, zero], position));
  const found = p.below(p.constant(-1), position);
  const replaced: Arm = (r) => {
    const halves: IrInstr[] = [];
    const q = positions(b.fresh, halves);
    const [end, length] = [q.add(position, q.length(search.needleText)), q.length(search.text)];
    const [inserted, before, after, head, joined] = Array.from({ length: 5 }, b.fresh);
    return [
      ...replacement(position, inserted),
      ...halves,
      ...substringText(b, instr, search.subject, zero, position, before),
      ...substringText(b, instr, search.subject, end, length, after),
      b.concat(before, inserted, head),
      b.concat(head, after, joined),
      carried(joined, r),
    ];
  };
  return [...body, b.branch(found, replaced, (r) => [carried(search.text, r)], result, CARRIER)];
};

/**
 * §22.1.3.20 steps 7-16. The occurrences are found one by one: what the replacement runs cannot change the strings. The
 * slots hold the accumulated string, the end of the last occurrence and where the next search starts, which past the
 * string's end finds nothing.
 */
const everyMatch: Splice = (b, instr, search, replacement) => (result) => {
  const output = b.slot("replaceAll result", VALUE);
  const [end, next] = [b.slot("replaceAll last end", POSITION), b.slot("replaceAll next search", POSITION)];
  const [from, position, previous, kept, inserted, last, rest] = Array.from({ length: 7 }, b.fresh);
  const [start, find, step]: IrInstr[][] = [[], [], []];
  const p = positions(b.fresh, start);
  const [zero, length, width] = [p.constant(0), p.length(search.text), p.length(search.needleText)];
  const advance = p.max(p.constant(1), width);
  const q = positions(b.fresh, find);
  const inside = q.below(from, q.add(length, q.constant(1)));
  find.push(realmCall("js.object.string-index-of", [search.subject, search.needle, from], position));
  const found = q.both(inside, q.below(q.constant(-1), position));
  const s = positions(b.fresh, step);
  const [after, following] = [s.add(position, width), s.add(position, advance)];
  return [
    ...emptyText(b, output),
    ...start,
    writeSlot(end, zero),
    writeSlot(next, zero),
    {
      kind: "while.loop",
      cond: [readSlot(next, from, I32), ...find],
      condValue: found,
      body: [
        readSlot(end, previous, I32),
        ...substringText(b, instr, search.subject, previous, position, kept),
        ...appendText(b, instr, output, kept),
        ...replacement(position, inserted),
        ...appendText(b, instr, output, inserted),
        ...step,
        writeSlot(end, after),
        writeSlot(next, following),
      ],
      result: null,
      resultType: null,
    },
    readSlot(end, last, I32),
    ...substringText(b, instr, search.subject, last, length, rest),
    ...appendText(b, instr, output, rest),
    readSlot(output, result, CARRIER),
  ];
};

/** The string with its first occurrence of the search string replaced. */
export const replaceFirst = replacing(firstMatch);
/** The string with every occurrence of the search string replaced; an empty one occurs at every position. */
export const replaceEvery = replacing(everyMatch);

function searchOf(b: ObjectStaticBuilders, { instr, receiver, args }: BuiltinCall): Search {
  const [text, needleText, subject, needle] = Array.from({ length: 4 }, b.fresh);
  const instrs = [
    ...argumentText(b, instr, receiver, text),
    carried(text, subject),
    ...argumentText(b, instr, args[0], needleText),
    carried(needleText, needle),
  ];
  return { text, subject, needleText, needle, instrs };
}

/**
 * ToString(replaceValue) and what it puts in for a match: itself, or its GetSubstitution where it holds `$`, which a
 * constant text answers here.
 */
function templateOf(b: ObjectStaticBuilders, { instr, args: [, value] }: BuiltinCall, search: Search) {
  const [text, template] = [b.fresh(), b.fresh()];
  const instrs = [...argumentText(b, instr, value, text), carried(text, template)];
  const itself: Arm = (r) => [b.intrinsic(instr, "js.value.as_string", [template], r)];
  const expanded =
    (position: IrValueId): Arm =>
    (r) => {
      const length = b.fresh();
      const body: IrInstr[] = [stringLength(search.text, length)];
      const at = positions(b.fresh, body).asNumber(position);
      const match = { subject: search.subject, length, matched: search.needleText, position: at };
      return [...body, ...substitution(b, instr, template, match, r)];
    };
  const known = value === undefined ? "undefined" : constantArgumentOf(b.definitions, value);
  if (known !== undefined) {
    const special = known.includes("$");
    const replacement: Replacement = (position, r) => (special ? expanded(position) : itself)(r);
    return { instrs, replacement };
  }
  const special = holdsLiteral(b, instrs, template, "$");
  const replacement: Replacement = (position, r) => [b.branch(special, expanded(position), itself, r, STRING)];
  return { instrs, replacement };
}

/** ToString(Call(`callback`, undefined, « searchString, 𝔽(position), string »)). */
const calledAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string, callback: IrValueId, search: Search): Replacement =>
  (position, text) => {
    const body: IrInstr[] = [];
    const number = positions(b.fresh, body).asNumber(position);
    const [boxed, self, answer] = Array.from({ length: 3 }, b.fresh);
    return [
      ...body,
      b.intrinsic(instr, "js.number.box", [number], boxed),
      b.intrinsic(instr, "js.value.undefined", [], self),
      ...callbackCall(b, instr, method, callback, self, [search.needle, boxed, search.subject], answer),
      ...b.stringOf(instr, answer, text),
    ];
  };

/** `functional` where the call's replacement is a function, else `templated`. */
function byReplacement(
  b: ObjectStaticBuilders,
  { instr, args: [, replacement] }: BuiltinCall,
  functional: (callback: IrValueId) => Arm,
  templated: Arm,
  result: IrValueId,
): IrInstr[] {
  if (replacement === undefined) return templated(result);
  const callable = b.callable(instr, replacement);
  return callable.known === false
    ? templated(result)
    : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)];
}
