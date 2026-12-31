// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8988) What the code of a direct matcher works on: its parameters and locals, the reads of the subject, and the
 * backtrack stack that all direct matchers of a module share.
 */
import type { FuncHandle, GlobalHandle, TypeHandle } from "../../../../wasm/model/instructions.js";
import {
  add,
  andThen,
  c,
  call,
  ge,
  get,
  gt,
  if_,
  inc,
  Locals,
  lt,
  mul,
  set,
  sub,
  tee,
  type X,
} from "../regexp-pattern-compiler/dsl.js";
import { find } from "../sequence-scans.js";
import type { RegExpVmBody } from "../regexp-vm-bodies.js";
import { inSet, type UnitSet } from "./unit-set.js";

export interface DirectMatcherOperands {
  /** `array (mut i32)`: the capture slots and the backtrack stack. */
  readonly words: TypeHandle;
  /** `array (mut i16)`: the subject's code units. */
  readonly units: TypeHandle;
  /** Mutable nullable `words` global: the backtrack stack all direct matchers share. */
  readonly stack: GlobalHandle;
  /** Makes the stack in the global, or doubles it. */
  readonly growStack: FuncHandle;
  /** Behind the last step of the budget: the step-cap RangeError, or an answer that says so; must not fall through. */
  readonly outOfSteps: X;
}

/** The parameters: subject data, offset and length, the first position, whether it is the only one, the capture slots. */
export const [DATA, OFFSET, LENGTH, START, STICKY, CAPTURES] = [0, 1, 2, 3, 4, 5];
const PARAMETERS = 6;
const INITIAL_STACK_WORDS = 256;

/** The body of the function `growStack` names. */
export function buildGrowStackBody({ words, stack }: Pick<DirectMatcherOperands, "words" | "stack">): RegExpVmBody {
  const grown = 0;
  const held: X = [{ op: "global.get", index: stack }, { op: "object.non_null" }];
  return {
    locals: [{ name: "grown", type: { kind: "ref_null", typeIdx: words } }],
    body: [
      { op: "global.get", index: stack },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...c(INITIAL_STACK_WORDS), { op: "sequence.new_default", type: words }, ...set(grown)],
        else: [
          ...mul([...held, { op: "sequence.length" }], c(2)),
          { op: "sequence.new_default", type: words },
          ...tee(grown),
          { op: "object.non_null" },
          ...c(0),
          ...held,
          ...c(0),
          ...held,
          { op: "sequence.length" },
          { op: "sequence.copy", to: words, from: words },
        ],
      },
      ...get(grown),
      { op: "global.set", index: stack },
    ],
  };
}

/** The locals of one matcher, and the code that reads the subject and keeps a way back. */
export function matcherFrame({ words, units, stack, growStack }: DirectMatcherOperands, slots: number) {
  const locals = new Locals(PARAMETERS);
  const i32 = (name: string) => locals.add(name);
  // Positions count from the start of the data, so that a read needs no offset.
  const [from, at, end, unit] = [i32("from"), i32("at"), i32("end"), i32("unit")];
  const [state, top, limit] = [i32("state"), i32("top"), i32("limit")];
  /** The work since the attempt began: the ways taken back and the units that loops took in place. */
  const [work, budget] = [i32("work"), i32("budget")];
  const frames = locals.add("frames", { kind: "ref", typeIdx: words });
  const slotLocals = Array.from({ length: slots }, (_, slot) => i32(`slot${slot}`));

  const unitAt = (place: X): X => [...get(DATA), ...place, { op: "sequence.get_unsigned", type: units }];
  const loadUnit = (ahead = 0): X => unitAt(ahead ? add(get(at), c(ahead)) : get(at));
  /** Whether the test holds for the unit `ahead` of the position, which is `inside` the subject. */
  const unitIs = (inside: X, ahead: number, test: (unit: number) => X): X =>
    andThen(inside, [...set(unit, loadUnit(ahead)), ...test(unit)]);
  const behindStart = gt(get(at), get(OFFSET));
  const beforeEnd = lt(get(at), get(end));
  const nextIsIn = (accepted: UnitSet): X => unitIs(beforeEnd, 0, (local) => inSet(accepted, local));
  // Share the fallback's private locals across all searches in this matcher.
  const scanLocals = () => ({
    a: locals.add("data", { kind: "ref", typeIdx: units }),
    aStart: i32("base"),
    place: i32("place"),
    last: i32("last"),
    wanted: i32("wanted"),
  });
  let scratch: ReturnType<typeof scanLocals> | undefined;
  /** Advance to the first occurrence of wanted in [position, end), or to end. */
  const seekUnit = (position: number, wanted: number): X => [
    ...get(DATA),
    ...get(position),
    ...sub(get(end), get(position)),
    ...c(wanted),
    find(units, (scratch ??= scanLocals())),
    ...set(unit),
    ...if_(lt(get(unit), c(0)), set(position, get(end)), set(position, add(get(position), get(unit)))),
  ];
  const reloadStack: X = [
    { op: "global.get", index: stack },
    { op: "object.non_null" },
    ...tee(frames),
    { op: "sequence.length" },
    ...set(limit),
  ];
  /** Keep a way back: a position or an old value, and the state that takes it. */
  const keep = (value: X, resume: number): X => [
    ...if_(ge(get(top), get(limit)), [...call(growStack), ...reloadStack]),
    ...get(frames),
    ...get(top),
    ...value,
    { op: "sequence.set", type: words },
    ...get(frames),
    ...add(get(top), c(1)),
    ...c(resume),
    { op: "sequence.set", type: words },
    ...inc(top, 2),
  ];
  return {
    ...{ locals, from, at, end, unit, state, top, work, budget, frames, slotLocals },
    ...{ seekUnit, unitAt, loadUnit, unitIs, nextIsIn, behindStart, beforeEnd, reloadStack, keep },
  };
}
export type MatcherFrame = ReturnType<typeof matcherFrame>;
