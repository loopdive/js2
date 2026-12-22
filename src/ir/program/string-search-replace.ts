// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * String.prototype.replace and replaceAll with a search value that is no RegExp: (#7931) the first occurrence of
 * ToString(searchValue) in ToString(this) (§22.1.3.19 steps 3-13, {@link replaceFirst}) or (#8429) every one
 * (§22.1.3.20 steps 3-16, {@link replaceEvery}) gives way to the replacement function's answer to (matched, position,
 * string), else to GetSubstitution of the template.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall } from "./dynamic-realm-calls.js";
import { methodAbort } from "./dynamic-regexp-test.js";
import { type Arm, I32 } from "./dynamic-value-chains.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { substitution } from "./get-substitution.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { argumentText, holdsLiteral, substringText } from "./string-operands.js";
import { positions, stringLength } from "./string-positions.js";

/** The slot of an i32 position in a string. */
const POSITION = { kind: "i32" } as const;

/** ToString(this) and ToString(searchValue), each as a native string and as the carrier the realm's callables take. */
interface Search {
  readonly text: IrValueId;
  readonly subject: IrValueId;
  readonly needleText: IrValueId;
  readonly needle: IrValueId;
  readonly instrs: readonly IrInstr[];
}

/** {@link replaceFirst}'s replacement at the i32 `position`: a native string handed to `insert`, or an abort. */
type FirstReplacement = (position: IrValueId, insert: (text: IrValueId) => Arm) => Arm;

/** {@link replaceEvery}'s replacement of the match at the i32 `position`, into the native string `text`. */
type EveryReplacement = (position: IrValueId, text: IrValueId) => IrInstr[];

/**
 * The string with its first occurrence of the search string replaced. A string search has no captures, so a template
 * without `$` is its own substitution; one with `$` (`$&`, `$$`, ...) is the run-time abort.
 */
export function replaceFirst(b: ObjectStaticBuilders, call: BuiltinCall, method: string, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const unsupported = methodAbort(b, instr, method);
  const search = searchOf(b, call);
  const splice =
    (replacement: FirstReplacement): Arm =>
    (r) => {
      const body: IrInstr[] = [];
      const p = positions(b.fresh, body);
      const zero = p.constant(0);
      const position = b.fresh();
      body.push(realmCall("js.object.string-index-of", [search.subject, search.needle, zero], position));
      const found = p.below(p.constant(-1), position);
      const insert =
        (inserted: IrValueId): Arm =>
        (s) => {
          const halves: IrInstr[] = [];
          const q = positions(b.fresh, halves);
          const [end, length] = [q.add(position, q.length(search.needleText)), q.length(search.text)];
          const [before, after, beforeText, afterText, head, joined] = Array.from({ length: 6 }, b.fresh);
          return [
            ...halves,
            realmCall("js.object.string-substring", [search.subject, zero, position], before),
            realmCall("js.object.string-substring", [search.subject, end, length], after),
            b.intrinsic(instr, "js.value.as_string", [before], beforeText),
            b.intrinsic(instr, "js.value.as_string", [after], afterText),
            b.concat(beforeText, inserted, head),
            b.concat(head, afterText, joined),
            carried(joined, s),
          ];
        };
      return [...body, b.branch(found, replacement(position, insert), (s) => [carried(search.text, s)], r, CARRIER)];
    };
  const templated: Arm = (r) => {
    const { text, special, instrs } = templateOf(b, call);
    const refused = unsupported("with a string search and a replacement template that holds '$'");
    const substitute: FirstReplacement = (_, insert) => (s) => [b.branch(special, refused, insert(text), s, CARRIER)];
    return [...instrs, ...splice(substitute)(r)];
  };
  const functional = (callback: IrValueId): Arm =>
    splice((position, insert) => (s) => {
      const answer = b.fresh();
      return [...calledAnswer(b, instr, method, callback, search)(position, answer), ...insert(answer)(s)];
    });
  return [...search.instrs, ...byReplacement(b, call, functional, templated, result)];
}

/** The string with every occurrence of the search string replaced; an empty one occurs at every position. */
export function replaceEvery(b: ObjectStaticBuilders, call: BuiltinCall, method: string, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const search = searchOf(b, call);
  const templated: Arm = (r) => {
    const { template, special, instrs } = templateOf(b, call);
    const expanded =
      (position: IrValueId): Arm =>
      (text) => {
        const length = b.fresh();
        const body: IrInstr[] = [stringLength(search.text, length)];
        const at = positions(b.fresh, body).asNumber(position);
        const match = { subject: search.subject, length, matched: search.needleText, position: at };
        return [...body, ...substitution(b, instr, template, match, text)];
      };
    const itself: Arm = (text) => [b.intrinsic(instr, "js.value.as_string", [template], text)];
    const substitute: EveryReplacement = (position, text) => [
      b.branch(special, expanded(position), itself, text, STRING),
    ];
    return [...instrs, ...everyMatch(b, instr, search, substitute)(r)];
  };
  const functional = (callback: IrValueId): Arm =>
    everyMatch(b, instr, search, calledAnswer(b, instr, method, callback, search));
  return [...search.instrs, ...byReplacement(b, call, functional, templated, result)];
}

/**
 * §22.1.3.20 steps 7-16. The occurrences are found one by one: what the replacement runs cannot change the strings. The
 * slots hold the accumulated string, the end of the last occurrence and where the next search starts, which past the
 * string's end finds nothing.
 */
const everyMatch =
  (b: ObjectStaticBuilders, instr: IrInstr, search: Search, replacement: EveryReplacement): Arm =>
  (result) => {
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

/** ToString(replaceValue) as the native string `text` and the carrier `template`, and whether it holds `$`. */
function templateOf(b: ObjectStaticBuilders, { instr, args }: BuiltinCall) {
  const [text, template] = [b.fresh(), b.fresh()];
  const instrs = [...argumentText(b, instr, args[1], text), carried(text, template)];
  const special = holdsLiteral(b, instrs, template, "$");
  return { text, template, special, instrs };
}

/** ToString(Call(`callback`, undefined, « searchString, 𝔽(position), string »)). */
const calledAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string, callback: IrValueId, search: Search): EveryReplacement =>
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
  const callable = b.holds(instr, replacement, ["function"]);
  return callable.known === false
    ? templated(result)
    : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)];
}
