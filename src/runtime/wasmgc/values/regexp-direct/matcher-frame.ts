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
  tee,
  type X,
} from "../regexp-pattern-compiler/dsl.js";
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
  /** Throws the step-cap RangeError; must not fall through. */
  readonly stepCapThrow: X;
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
  /** (#9152) Where the loop that the pattern begins with has ended (`leadingLoop`). */
  const runEnd = i32("run-end");
  const frames = locals.add("frames", { kind: "ref", typeIdx: words });
  const slotLocals = Array.from({ length: slots }, (_, slot) => i32(`slot${slot}`));

  const loadUnit = (ahead = 0): X => [
    ...get(DATA),
    ...(ahead ? add(get(at), c(ahead)) : get(at)),
    { op: "sequence.get_unsigned", type: units },
  ];
  /** Whether the test holds for the unit `ahead` of the position, which is `inside` the subject. */
  const unitIs = (inside: X, ahead: number, test: (unit: number) => X): X =>
    andThen(inside, [...set(unit, loadUnit(ahead)), ...test(unit)]);
  const behindStart = gt(get(at), get(OFFSET));
  const beforeEnd = lt(get(at), get(end));
  const nextIsIn = (accepted: UnitSet): X => unitIs(beforeEnd, 0, (local) => inSet(accepted, local));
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
    ...{ locals, from, at, end, unit, state, top, work, budget, runEnd, frames, slotLocals },
    ...{ loadUnit, unitIs, nextIsIn, behindStart, beforeEnd, reloadStack, keep },
  };
}
export type MatcherFrame = ReturnType<typeof matcherFrame>;
