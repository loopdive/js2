// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) RegExp.prototype[@@replace] (§22.2.6.11) for the realm's own `exec` and a string replacement, past its
 * conversions: the search loop around the shared RegExpBuiltinExec core (`regexp-test-body.ts`) and GetSubstitution
 * (§22.1.3.19.1) of each match. A global RegExp searches from 0 until a miss, the core writing `lastIndex` as each
 * RegExpBuiltinExec does, so the final miss leaves it 0; an empty match moves the next search on by
 * AdvanceStringIndex. Any other RegExp searches once, from `lastIndex` where it is sticky. `$<` stays literal: the IR
 * calls this only in programs whose literals name no group, where namedCaptures is undefined.
 *
 * The result is one growable UTF-16 array. The subject between matches and each substitution are copied in as a
 * segment (data, start, count), so no intermediate string is made.
 */
import { RE_FLAG_G, RE_FLAG_U, RE_FLAG_V } from "../../contracts/regexp-bytecode.js";
import type { Instr, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { RE_FIELD_FLAGS, RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import type { RegExpBuiltinExecOperands, RegExpBuiltinMatch } from "./regexp-test-body.js";

export interface RegExpReplaceOperands extends Omit<RegExpBuiltinExecOperands, "search"> {
  /** Pushes the flat replacement template, ToString(replaceValue). */
  readonly replacement: readonly Instr[];
  /** The UTF-16 code unit array of a flat string. */
  readonly units: TypeHandle;
  /** The f64 local the core reads as `lastIndex`: the next search's start. */
  readonly position: number;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const int = (value: number): Instr => ({ op: "i32.const", value });
const add = (): Instr => ({ op: "i32.add" });
const sub = (): Instr => ({ op: "i32.sub" });
const I32 = { kind: "i32" } as const;
const when = (then: Instr[], otherwise: Instr[] = []): Instr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  else: otherwise,
});
/** `block { loop { body } }`: in `body`, `br 1` leaves and `br 0` repeats. */
const loop = (body: Instr[]): Instr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [{ op: "loop", blockType: { kind: "empty" }, body }],
});
const unitOf = (char: string): number => char.charCodeAt(0);
const SURROGATE_MASK = 0xfc00;
const LOCALS = ["length", "next", "start", "end", "from", "count", "t", "step", "index", "code"] as const;

/**
 * The function's locals and its reads of them. `out[0, length)` is the result so far; `segment[from, from + count)`
 * the code units the next append copies; `start` / `end` the match; `next` the subject position the result has reached;
 * `t` / `step` GetSubstitution's position in the template and its advance; `index` / `code` a reference's operands.
 */
function replaceFrame(
  d: RegExpReplaceOperands,
  match: RegExpBuiltinMatch,
  local: (name: string, type: ValType) => number,
) {
  const units = { kind: "ref", typeIdx: d.units } as const;
  const named = Object.fromEntries(LOCALS.map((name) => [name, local(name, I32)])) as Record<
    (typeof LOCALS)[number],
    number
  >;
  const frame = {
    d,
    ...match,
    ...named,
    template: local("template", { kind: "ref", typeIdx: d.flatString }),
    out: local("out", units),
    grown: local("grown", units),
    segment: local("segment", { kind: "ref_null", typeIdx: d.units }),
    field: (string: number, fieldIdx: number): Instr[] => [
      get(string),
      { op: "struct.get", typeIdx: d.flatString, fieldIdx },
    ],
    lengthOf: (string: number): Instr[] => frame.field(string, 0),
    /** The code unit of the flat `string` at `at`. */
    unit: (string: number, at: Instr[]): Instr[] => [
      ...frame.field(string, 2),
      ...frame.field(string, 1),
      ...at,
      add(),
      { op: "array.get_u", typeIdx: d.units },
    ],
    slot: (at: Instr[]): Instr[] => [get(match.captures), ...at, { op: "array.get", typeIdx: d.words }],
    flagSet: (mask: number): Instr[] => [
      get(d.regexp),
      { op: "struct.get", typeIdx: d.carrier, fieldIdx: RE_FIELD_FLAGS },
      int(mask),
      { op: "i32.and" },
      int(0),
      { op: "i32.ne" },
    ],
    /** The code units [a, b) of the flat `string` as the segment. */
    segmentOf: (string: number, a: Instr[], b: Instr[]): Instr[] => [
      ...frame.field(string, 2),
      set(frame.segment),
      ...frame.field(string, 1),
      ...a,
      add(),
      set(named.from),
      ...b,
      ...structuredClone(a),
      sub(),
      set(named.count),
    ],
  };
  return frame;
}
type ReplaceFrame = ReturnType<typeof replaceFrame>;

/** The string `replace` answers: the search loop around the core's instructions, which read `position`. */
export function regExpReplaceResult(
  d: RegExpReplaceOperands,
  exec: { readonly core: readonly Instr[]; readonly match: RegExpBuiltinMatch },
  local: (name: string, type: ValType) => number,
): Instr[] {
  const f = replaceFrame(d, exec.match, local);
  return [
    ...d.replacement,
    set(f.template),
    ...f.lengthOf(d.subject),
    ...f.lengthOf(f.template),
    add(),
    { op: "array.new_default", typeIdx: d.units },
    set(f.out),
    ...f.flagSet(RE_FLAG_G),
    when([{ op: "f64.const", value: 0 }, set(d.position)]),
    loop([
      ...exec.core,
      get(f.matched),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      ...f.slot([int(0)]),
      set(f.start),
      ...f.slot([int(1)]),
      set(f.end),
      ...f.segmentOf(d.subject, [get(f.next)], [get(f.start)]),
      ...append(f),
      ...substitution(f),
      get(f.end),
      set(f.next),
      ...f.flagSet(RE_FLAG_G),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      get(f.end),
      get(f.start),
      { op: "i32.eq" },
      when(advanceStringIndex(f)),
      get(f.end),
      { op: "f64.convert_i32_s" },
      set(d.position),
      { op: "br", depth: 0 },
    ]),
    ...f.segmentOf(d.subject, [get(f.next)], f.lengthOf(d.subject)),
    ...append(f),
    get(f.length),
    int(0),
    get(f.out),
    { op: "struct.new", typeIdx: d.flatString },
    { op: "extern.convert_any" },
  ];
}

/** Copy the segment to the end of `out`, which doubles first where it is too short. */
function append({ d, out, grown, segment, length, from, count }: ReplaceFrame): Instr[] {
  const copy: Instr = { op: "array.copy", dstTypeIdx: d.units, srcTypeIdx: d.units };
  return [
    get(length),
    get(count),
    add(),
    get(out),
    { op: "array.len" },
    { op: "i32.gt_u" },
    when([
      get(length),
      get(count),
      add(),
      int(1),
      { op: "i32.shl" },
      { op: "array.new_default", typeIdx: d.units },
      tee(grown),
      int(0),
      get(out),
      int(0),
      get(length),
      { ...copy },
      get(grown),
      set(out),
    ]),
    get(out),
    get(length),
    get(segment),
    get(from),
    get(count),
    copy,
    get(length),
    get(count),
    add(),
    set(length),
  ];
}

/** `end` past the empty match there: one code unit, or a surrogate pair's two where the RegExp is fullUnicode. */
function advanceStringIndex(f: ReplaceFrame): Instr[] {
  const isSurrogate = (at: Instr[], bits: number): Instr[] => [
    ...f.unit(f.d.subject, at),
    int(SURROGATE_MASK),
    { op: "i32.and" },
    int(bits),
    { op: "i32.eq" },
  ];
  return [
    get(f.end),
    int(1),
    add(),
    set(f.end),
    ...f.flagSet(RE_FLAG_U | RE_FLAG_V),
    get(f.end),
    ...f.lengthOf(f.d.subject),
    { op: "i32.lt_s" },
    { op: "i32.and" },
    when([
      ...isSurrogate([get(f.end), int(1), sub()], 0xd800),
      ...isSurrogate([get(f.end)], 0xdc00),
      { op: "i32.and" },
      when([get(f.end), int(1), add(), set(f.end)]),
    ]),
  ];
}

/**
 * GetSubstitution: each step appends one segment of `step` template units, by default the unit at `t` (also `$$`'s
 * `$`), or the match, the subject before or after it, or capture n of `$n` / `$nn` where n names one (1 <= n <= m).
 */
function substitution(f: ReplaceFrame): Instr[] {
  const { template, t, step, code } = f;
  // `code` is the unit after a `$`, then a digit's value.
  const reference = (char: string, then: Instr[], otherwise: Instr[]): Instr[] => [
    get(code),
    int(unitOf(char)),
    { op: "i32.eq" },
    when(then, otherwise),
  ];
  const references: Instr[] = [
    ...f.unit(template, [get(t), int(1), add()]),
    set(code),
    int(2),
    set(step),
    ...reference(
      "$",
      [],
      reference(
        "&",
        f.segmentOf(f.d.subject, [get(f.start)], [get(f.end)]),
        reference(
          "`",
          f.segmentOf(f.d.subject, [int(0)], [get(f.start)]),
          reference("'", f.segmentOf(f.d.subject, [get(f.end)], f.lengthOf(f.d.subject)), [
            ...decimal(f, [get(t), int(1), add()]),
            when([get(code), set(f.index), ...capture(f)], [int(1), set(step)]),
          ]),
        ),
      ),
    ),
  ];
  return [
    int(0),
    set(t),
    loop([
      get(t),
      ...f.lengthOf(template),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 1 },
      ...f.segmentOf(template, [get(t)], [get(t), int(1), add()]),
      int(1),
      set(step),
      ...f.unit(template, [get(t)]),
      int(unitOf("$")),
      { op: "i32.eq" },
      ...below(f, [get(t), int(1), add()]),
      { op: "i32.and" },
      when(references),
      ...append(f),
      get(t),
      get(step),
      add(),
      set(t),
      { op: "br", depth: 0 },
    ]),
  ];
}

/** Whether the template position `at` is inside it. */
function below(f: ReplaceFrame, at: Instr[]): Instr[] {
  return [...at, ...f.lengthOf(f.template), { op: "i32.lt_s" }];
}

/** Whether the template unit at `at` is a decimal digit, its value left in `code`. */
function decimal(f: ReplaceFrame, at: Instr[]): Instr[] {
  return [...f.unit(f.template, at), int(unitOf("0")), sub(), tee(f.code), int(10), { op: "i32.lt_u" }];
}

/**
 * `$n` / `$nn` with the first digit's value in `index`: a second digit makes it two-digit where the RegExp has that
 * many captures m; then capture `index` where 1 <= index <= m (empty where its group did not participate), else the
 * reference's own `step` units, literally.
 */
function capture(f: ReplaceFrame): Instr[] {
  const { t, step, index, code, count } = f;
  const captureCount = (): Instr[] => [
    get(f.d.regexp),
    { op: "struct.get", typeIdx: f.d.carrier, fieldIdx: RE_FIELD_NGROUPS },
    int(1),
    sub(),
  ];
  const groupSlot = (offset: number): Instr[] => f.slot([get(index), int(1), { op: "i32.shl" }, int(offset), add()]);
  return [
    ...below(f, [get(t), int(2), add()]),
    when([
      ...decimal(f, [get(t), int(2), add()]),
      when([
        get(index),
        int(10),
        { op: "i32.mul" },
        get(code),
        add(),
        tee(code),
        ...captureCount(),
        { op: "i32.le_u" },
        when([get(code), set(index), int(3), set(step)]),
      ]),
    ]),
    get(index),
    int(1),
    sub(),
    ...captureCount(),
    { op: "i32.lt_u" },
    when(
      [
        ...groupSlot(0),
        int(0),
        { op: "i32.lt_s" },
        when([int(0), set(count)], f.segmentOf(f.d.subject, groupSlot(0), groupSlot(1))),
      ],
      [get(step), set(count)],
    ),
  ];
}
