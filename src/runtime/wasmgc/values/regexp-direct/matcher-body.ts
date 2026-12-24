// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8988) The search of one pattern as a Wasm function: `__regex_search` for a program known when the module is built.
 * It tries the same alternatives in the same order as the interpreter (`regexp-vm-arms.ts`), but its place in the
 * pattern is its place in the code. Three things replace the interpreter's work:
 *
 * - A split looks at the next unit first (`matcher-steps.ts`).
 * - The captures are locals. A step that writes one keeps the old value on the backtrack stack, not a copy of all.
 * - The way back is two words: a position or an old value, and the number of the state that takes it.
 */
import type { LocalDef } from "../../../../wasm/model/instructions.js";
import {
  REGEX_STEP_CAP,
  REGEX_STEP_CAP_LEN_SATURATION,
  REGEX_STEP_CAP_PER_UNIT,
} from "../../../contracts/regexp-bytecode.js";
import {
  add,
  block,
  br,
  brIf,
  c,
  call,
  eqz,
  ge,
  get,
  gt,
  if_,
  inc,
  loop,
  lt,
  mul,
  resolveLabels,
  ret,
  sel,
  set,
  type X,
} from "../regexp-pattern-compiler/dsl.js";
import type { RegExpVmBody } from "../regexp-vm-bodies.js";
import { DATA, LENGTH, matcherFrame, OFFSET, START, STICKY, type DirectMatcherOperands } from "./matcher-frame.js";
import { stepCode } from "./matcher-steps.js";
import {
  enteredSteps,
  firstUnits,
  leadingLoop,
  matchesOnlyAtStart,
  searchWindow,
  type PatternStep,
} from "./program-flow.js";
import { inSet } from "./unit-set.js";

/** `(data, offset, length, start, sticky, captures) -> i32`: whether the pattern matches, its captures in the array. */
export function buildDirectMatcherBody(
  steps: readonly PatternStep[],
  captureSlots: number,
  slots: number,
  operands: DirectMatcherOperands,
): RegExpVmBody {
  const { words, units, stack, growStack, stepCapThrow } = operands;
  const frame = matcherFrame(operands, slots);
  const { locals, from, at, end, unit, state, top, work, budget, runEnd, frames, slotLocals, reloadStack } = frame;
  const entered = enteredSteps(steps);
  const code = stepCode(steps, entered, captureSlots, words, frame);

  /** Back to the last way kept, or to the next first position where none is left. */
  const backtrack: X = [
    ...brIf("attempt", eqz(get(top))),
    ...inc(work),
    ...if_(gt(get(work), get(budget)), stepCapThrow),
    ...inc(top, -2),
    ...set(at, [...get(frames), ...get(top), { op: "sequence.get", type: words }]),
    ...set(state, [...get(frames), ...add(get(top), c(1)), { op: "sequence.get", type: words }]),
    ...br("run"),
  ];

  let run: X = [
    ...get(state),
    {
      op: "br_table",
      targets: Array.from({ length: entered.length + slots }, (_, target) => target),
      defaultDepth: 0,
    },
  ];
  for (const here of entered) run = [...block(`step${here}`, run), ...code(here)];
  // The interpreter takes the old values back in one step, so they are no work.
  slotLocals.forEach((slot, index) => {
    run = [...block(`slot${index}`, run), ...set(slot, get(at)), ...inc(work, -1), ...br("fail")];
  });

  const first = firstUnits(steps, 0);
  const unitAt = (place: X): X => [...get(DATA), ...place, { op: "sequence.get_unsigned", type: units }];
  const lastTry = matchesOnlyAtStart(steps) ? c(1) : get(STICKY);
  const window = searchWindow(steps);
  const skipWindow: X = window
    ? [
        ...if_(gt(add(get(from), c(window.size)), get(end)), ret(c(0))),
        ...set(unit, unitAt(add(get(from), c(window.size - 1)))),
        ...if_(eqz(inSet(window.units, unit)), [...if_(lastTry, ret(c(0))), ...inc(from, window.size), ...br("seek")]),
      ]
    : [];
  /** Go to the next position where a match can begin, or answer that there is none. */
  const seek: X = first
    ? loop("seek", [
        ...skipWindow,
        ...if_(ge(get(from), get(end)), ret(c(0))),
        ...set(unit, unitAt(get(from))),
        ...if_(eqz(inSet(first, unit)), [...if_(lastTry, ret(c(0))), ...inc(from), ...br("seek")]),
      ])
    : if_(gt(get(from), get(end)), ret(c(0)));

  const longest = c(REGEX_STEP_CAP_LEN_SATURATION);
  const body: X = [
    // A start as large as an i32 holds would wrap once the offset is added.
    ...if_(gt(get(START), get(LENGTH)), ret(c(0))),
    { op: "global.get", index: stack },
    { op: "object.is_null" },
    ...if_([], call(growStack)),
    ...reloadStack,
    ...slotLocals.flatMap((slot) => set(slot, c(-1))),
    ...set(end, add(get(OFFSET), get(LENGTH))),
    ...set(from, add(get(OFFSET), sel({ kind: "i32" }, lt(get(START), c(0)), c(0), get(START)))),
    ...set(
      budget,
      add(
        c(REGEX_STEP_CAP),
        mul(sel({ kind: "i32" }, lt(get(LENGTH), longest), get(LENGTH), longest), c(REGEX_STEP_CAP_PER_UNIT)),
      ),
    ),
    ...loop("positions", [
      ...seek,
      ...set(at, get(from)),
      ...set(work, c(0)),
      ...set(state, c(0)),
      ...block("attempt", loop("run", [...block("fail", run), ...backtrack])),
      ...if_(lastTry, ret(c(0))),
      ...inc(from),
      ...(leadingLoop(steps) === undefined ? [] : if_(gt(get(runEnd), get(from)), set(from, get(runEnd)))),
      ...br("positions"),
    ]),
    { op: "unreachable" },
  ];
  return { locals: locals.defs as LocalDef[], body: resolveLabels(body) };
}
