// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) RegExp.prototype[@@replace] (§22.2.6.11) for the realm's own `exec` and a string replacement, past its
 * conversions: the search loop around the shared RegExpBuiltinExec core (`regexp-test-body.ts`) and GetSubstitution
 * (§22.1.3.19.1) of each match. The IR passes the search position: 0 for a global RegExp, whose `lastIndex` the spec
 * does not read, else ToNumber(lastIndex). A global RegExp searches until a miss, the core writing `lastIndex` as each
 * RegExpBuiltinExec does, so the final miss leaves it 0; an empty match moves the next search on by
 * AdvanceStringIndex. The capture names table resolves named substitutions, including absent captures.
 *
 * With an empty template a single retained span is a view. Otherwise the result uses one
 * growable UTF-16 array. The subject between matches, each substitution and each `$`-free run of
 * the template are copied in as a segment (data, start, count), so no intermediate string is made.
 *
 * Also the flags read the IR makes first (`__realm_regexp_global`, {@link regExpGlobalBody}).
 */
import { REGEXP_GLOBAL_ANSWER } from "../../../shared/contracts/regexp-global-answer.js";
import { RE_FLAG_G, RE_FLAG_U, RE_FLAG_V } from "../../contracts/regexp-bytecode.js";
import type { LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  i32Const as int,
  ifEmpty as when,
  localGet as get,
  localSet as set,
  localTee as tee,
  isHeldObject,
} from "./emit-idioms.js";
import { ORDINARY_OBJECT_COUNT_FIELD } from "./ordinary-object-storage-bodies.js";
import { objectFlags } from "./ordinary-object-descriptor-common.js";
import { BUILTIN_GUARDED_FLAG } from "./builtin-function-layouts.js";
import { namedSubstitution } from "./regexp-named-substitution.js";
import { RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import { advanceStringIndexInstrs, regExpFlagSet } from "./regexp-shared-instrs.js";
import type { RegExpBuiltinExecOperands, RegExpBuiltinMatch } from "./regexp-test-body.js";

export interface RegExpReplaceOperands extends Omit<RegExpBuiltinExecOperands, "search"> {
  /** Pushes the flat replacement template, ToString(replaceValue). */
  readonly replacement: readonly NeutralInstr[];
  /** The f64 parameter the core reads as `lastIndex`: the next search's start. */
  readonly position: number;
  /** The most code units of a string, and the throw of a longer result. */
  readonly longest: { readonly units: number; readonly exceeded: readonly NeutralInstr[] };
}

const add = (): PlainInstr => ({ op: "i32.add" });
const sub = (): PlainInstr => ({ op: "i32.sub" });
const I32 = { kind: "i32" } as const;
const DOLLAR = "$".charCodeAt(0);
const LOCALS = [
  "length",
  "next",
  "start",
  "end",
  "from",
  "count",
  "t",
  "step",
  "run",
  "index",
  "code",
  "size",
  "view",
  "offset",
] as const;

/**
 * The function's locals and its reads of them. `out[0, length)` is the result so far; `segment[from, from + count)`
 * the code units the next append copies; `start` / `end` the match; `next` the subject position the result has reached;
 * `t` / `step` GetSubstitution's position in the template and its advance; `run` the end of a `$`-free run; `index` /
 * `code` a reference's operands; `size` what an append needs; `global` / `unicode` the RegExp's flags.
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
    names: local("capture names", { kind: "ref", typeIdx: d.words }),
    remaining: local("names remaining", I32),
    cursor: local("name cursor", I32),
    keySize: local("name length", I32),
    keyIndex: local("name index", I32),
    global: local("global", I32),
    unicode: local("unicode", I32),
    template: local("template", { kind: "ref", typeIdx: d.flatString }),
    out: local("out", units),
    grown: local("grown", units),
    segment: local("segment", { kind: "ref_null", typeIdx: d.units }),
    field: (string: number, fieldIdx: number): NeutralInstr[] => [
      get(string),
      { op: "record.get", type: d.flatString, field: fieldIdx },
    ],
    lengthOf: (string: number): NeutralInstr[] => frame.field(string, 0),
    /** The code unit of the flat `string` at `at`. */
    unit: (string: number, at: NeutralInstr[]): NeutralInstr[] => [
      ...frame.field(string, 2),
      ...frame.field(string, 1),
      ...at,
      add(),
      { op: "sequence.get_unsigned", type: d.units },
    ],
    slot: (at: NeutralInstr[]): NeutralInstr[] => [get(match.captures), ...at, { op: "sequence.get", type: d.words }],
    /** The code units [a, b) of the flat `string` as the segment. */
    segmentOf: (string: number, a: NeutralInstr[], b: NeutralInstr[]): NeutralInstr[] => [
      ...frame.field(string, 2),
      set(frame.segment),
      ...frame.field(string, 1),
      ...a,
      add(),
      set(named.from),
      // count = b - a, with a read back as from - offset.
      ...b,
      get(named.from),
      sub(),
      ...frame.field(string, 1),
      add(),
      set(named.count),
    ],
  };
  return frame;
}
export type ReplaceFrame = ReturnType<typeof replaceFrame>;

/** The string `replace` answers: the search loop around the core's instructions, which read `position`. */
export function regExpReplaceResult(
  d: RegExpReplaceOperands,
  exec: { readonly core: readonly NeutralInstr[]; readonly match: RegExpBuiltinMatch },
  local: (name: string, type: ValType) => number,
): NeutralInstr[] {
  const f = replaceFrame(d, exec.match, local);
  return [
    ...regExpFlagSet(d.regexp, d.carrier, RE_FLAG_G),
    set(f.global),
    ...regExpFlagSet(d.regexp, d.carrier, RE_FLAG_U | RE_FLAG_V),
    set(f.unicode),
    ...d.replacement,
    set(f.template),
    ...f.lengthOf(f.template),
    when(
      [
        ...f.lengthOf(d.subject),
        ...f.lengthOf(f.template),
        add(),
        { op: "sequence.new_default", type: d.units },
        set(f.out),
      ],
      [int(1), set(f.view), ...f.field(d.subject, 2), set(f.out)],
    ),
    blockLoop([
      ...exec.core,
      get(f.matched),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      ...f.slot([int(0)]),
      set(f.start),
      ...f.slot([int(1)]),
      set(f.end),
      ...f.segmentOf(d.subject, [get(f.next)], [get(f.start)]),
      ...retain(f),
      ...f.lengthOf(f.template),
      when(substitution(f)),
      get(f.end),
      set(f.next),
      get(f.global),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      get(f.end),
      get(f.start),
      { op: "i32.eq" },
      when([
        ...advanceStringIndexInstrs({ nativeStr: d.flatString, dataTypeIdx: d.units }, d.subject, f.end, f.unicode),
        set(f.end),
      ]),
      get(f.end),
      { op: "f64.convert_i32_s" },
      set(d.position),
      { op: "br", depth: 0 },
    ]),
    ...f.segmentOf(d.subject, [get(f.next)], f.lengthOf(d.subject)),
    ...retain(f),
    get(f.view),
    get(f.length),
    { op: "i32.eqz" },
    { op: "i32.and" },
    when([get(f.template), { op: "value.from_object" }, { op: "return" }]),
    get(f.length),
    get(f.offset),
    get(f.out),
    { op: "record.new", type: d.flatString },
    { op: "value.from_object" },
  ];
}

/** For deletion keep the first nonempty span by its absolute offset. Never write into the subject. */
function retain(f: ReplaceFrame): NeutralInstr[] {
  const { d, view, offset, from, length, count, out, segment } = f;
  const materialize: NeutralInstr[] = [
    ...f.lengthOf(d.subject),
    { op: "sequence.new_default", type: d.units },
    tee(out),
    int(0),
    get(segment),
    get(offset),
    get(length),
    { op: "sequence.copy", to: d.units, from: d.units },
    int(0),
    set(view),
    int(0),
    set(offset),
    ...copySegment(f),
  ];
  return [
    get(count),
    when([
      get(view),
      when<NeutralInstr>(
        [get(length), when(materialize, [get(from), set(offset), get(count), set(length)])],
        append(f),
      ),
    ]),
  ];
}

/** Copy the segment to the end of `out`, which first grows to the double, at most a string's length, where it is too short. */
function append(f: ReplaceFrame): NeutralInstr[] {
  const { d, out, grown, length, count, size } = f;
  return [
    get(length),
    get(count),
    add(),
    get(out),
    { op: "sequence.length" },
    { op: "i32.gt_u" },
    when([
      get(length),
      get(count),
      add(),
      tee(size),
      int(d.longest.units),
      { op: "i32.gt_u" },
      when([...d.longest.exceeded]),
      get(size),
      int(1),
      { op: "i32.shl" },
      int(d.longest.units),
      get(size),
      int(d.longest.units / 2),
      { op: "i32.lt_u" },
      { op: "select" },
      { op: "sequence.new_default", type: d.units },
      tee(grown),
      int(0),
      get(out),
      int(0),
      get(length),
      { op: "sequence.copy", to: d.units, from: d.units },
      get(grown),
      set(out),
    ]),
    ...copySegment(f),
  ];
}

function copySegment({ d, out, segment, length, from, count }: ReplaceFrame): NeutralInstr[] {
  return [
    get(out),
    get(length),
    get(segment),
    get(from),
    get(count),
    { op: "sequence.copy", to: d.units, from: d.units },
    get(length),
    get(count),
    add(),
    set(length),
  ];
}

/**
 * GetSubstitution: each step appends one segment and moves `step` template units on: a `$`-free run whole, or a
 * reference: `$$`'s `$`, the match, the subject before or after it, capture n of `$n` / `$nn` where n names one
 * (1 <= n <= m), else the `$` alone.
 */
function substitution(f: ReplaceFrame): NeutralInstr[] {
  const { template, t, step, code, run } = f;
  // `code` is the unit after a `$`, then a digit's value.
  const reference = (char: string, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
    get(code),
    int(char.charCodeAt(0)),
    { op: "i32.eq" },
    when(then, otherwise),
  ];
  const references: NeutralInstr[] = [
    ...f.segmentOf(template, [get(t)], [get(t), int(1), add()]),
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
          reference(
            "'",
            f.segmentOf(f.d.subject, [get(f.end)], f.lengthOf(f.d.subject)),
            reference("<", namedSubstitution(f), [
              ...decimal(f, [get(t), int(1), add()]),
              when([get(code), set(f.index), ...capture(f)], [int(1), set(step)]),
            ]),
          ),
        ),
      ),
    ),
  ];
  const literalRun: NeutralInstr[] = [
    get(t),
    int(1),
    add(),
    set(run),
    blockLoop([
      ...below(f, [get(run)]),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      ...f.unit(template, [get(run)]),
      int(DOLLAR),
      { op: "i32.eq" },
      { op: "br_if", depth: 1 },
      get(run),
      int(1),
      add(),
      set(run),
      { op: "br", depth: 0 },
    ]),
    ...f.segmentOf(template, [get(t)], [get(run)]),
    get(run),
    get(t),
    sub(),
    set(step),
  ];
  return [
    int(0),
    set(t),
    blockLoop([
      get(t),
      ...f.lengthOf(template),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 1 },
      ...f.unit(template, [get(t)]),
      int(DOLLAR),
      { op: "i32.eq" },
      ...below(f, [get(t), int(1), add()]),
      { op: "i32.and" },
      when(references, literalRun),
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
function below(f: ReplaceFrame, at: NeutralInstr[]): NeutralInstr[] {
  return [...at, ...f.lengthOf(f.template), { op: "i32.lt_s" }];
}

/** Whether the template unit at `at` is a decimal digit, its value left in `code`. */
function decimal(f: ReplaceFrame, at: NeutralInstr[]): NeutralInstr[] {
  return [...f.unit(f.template, at), int("0".charCodeAt(0)), sub(), tee(f.code), int(10), { op: "i32.lt_u" }];
}

/**
 * `$n` / `$nn` with the first digit's value in `index`: a second digit makes it two-digit where the RegExp has that
 * many captures m; then capture `index` where 1 <= index <= m (empty where its group did not participate), else the
 * reference's own `step` units, literally.
 */
function capture(f: ReplaceFrame): NeutralInstr[] {
  const { t, step, index, code, count } = f;
  const captureCount = (): NeutralInstr[] => [
    get(f.d.regexp),
    { op: "record.get", type: f.d.carrier, field: RE_FIELD_NGROUPS },
    int(1),
    sub(),
  ];
  const groupSlot = (offset: number): NeutralInstr[] =>
    f.slot([get(index), int(1), { op: "i32.shl" }, int(offset), add()]);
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

/**
 * `__realm_regexp_global(regexp) -> i32`: whether the RegExp is global, read from its matcher, where its only own
 * property is `lastIndex` (which it is created with and cannot lose). Any other own property may be a `flags`,
 * `global` or `unicode` that Get(R, "flags") would see instead, so the answer is `shadowed`. The caller has excluded a
 * RegExp that inherits from another prototype (`unlessSubclassMade`). (#8150) With `guard` (the
 * global holding %RegExp.prototype%), so is any RegExp once a write has changed that object (cleared its guard mark),
 * and %RegExp.prototype% itself, whose `flags` is `""`, answers not global while it is unchanged.
 */
export function regExpGlobalBody(d: {
  readonly object: TypeHandle;
  readonly matcherField: number;
  readonly carrier: TypeHandle;
  readonly guard?: { readonly prototype: number; readonly objectTypeIdx: number };
}): { locals: LocalDef[]; body: NeutralInstr[] } {
  const [object, matcher] = [1, 2];
  const intact: NeutralInstr[] = d.guard
    ? [
        ...objectFlags(d.guard.objectTypeIdx, [{ op: "global.get", index: d.guard.prototype }]),
        int(BUILTIN_GUARDED_FLAG),
        { op: "i32.and" },
        int(0),
        { op: "i32.ne" },
      ]
    : [];
  const prototype: NeutralInstr[] = d.guard
    ? [
        ...isHeldObject([get(0)], [{ op: "global.get", index: d.guard.prototype }]),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...intact,
            {
              op: "if",
              blockType: { kind: "val", type: I32 },
              then: [int(0)],
              else: [int(REGEXP_GLOBAL_ANSWER.shadowed)],
            },
            { op: "return" },
          ],
        },
      ]
    : [];
  return {
    locals: [
      { name: "object", type: { kind: "ref", typeIdx: d.object } },
      { name: "matcher", type: { kind: "ref", typeIdx: d.carrier } },
    ],
    body: [
      ...prototype,
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: d.object },
      tee(object),
      { op: "record.get", type: d.object, field: ORDINARY_OBJECT_COUNT_FIELD },
      int(1),
      { op: "i32.eq" },
      ...(d.guard ? [...intact, { op: "i32.and" } as NeutralInstr] : []),
      {
        op: "if",
        blockType: { kind: "val", type: I32 },
        then: [
          get(object),
          { op: "record.get", type: d.object, field: d.matcherField },
          set(matcher),
          ...regExpFlagSet(matcher, d.carrier, RE_FLAG_G),
        ],
        else: [int(REGEXP_GLOBAL_ANSWER.shadowed)],
      },
    ],
  };
}
