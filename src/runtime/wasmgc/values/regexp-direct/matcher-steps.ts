// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8988) The code of a pattern's steps. A split looks at the next unit first: an arm that cannot start with it is never
 * tried, and no way back is kept where the other arm cannot.
 */
import type { TypeHandle } from "../../../../wasm/model/instructions.js";
import { ReOp } from "../../../contracts/regexp-bytecode.js";
import {
  add,
  br,
  brIf,
  c,
  eq,
  eqz,
  get,
  gt,
  if_,
  inc,
  loop,
  lt,
  ne,
  ret,
  sel,
  set,
  sub,
  type X,
} from "../regexp-pattern-compiler/dsl.js";
import { CAPTURES, OFFSET, type MatcherFrame } from "./matcher-frame.js";
import { firstUnits, type PatternStep, unitLoop } from "./program-flow.js";
import { complement, disjoint, inSet, isLineTerminator, isWordUnit, onlyUnit } from "./unit-set.js";

/**
 * The code from an entered step until one goes elsewhere or the next entered step begins. It leaves to the labels
 * `step<n>` and `run` (with the state set), or to `fail`.
 */
export function stepCode(
  steps: readonly PatternStep[],
  entered: readonly number[],
  /** (#9152) The loop the pattern begins with (`leadingLoop`), and the local for where it ended. */
  leading: { readonly split: number; readonly end: number } | undefined,
  words: TypeHandle,
  {
    at,
    end,
    unit,
    state,
    work,
    slotLocals,
    unitAt,
    loadUnit,
    unitIs,
    nextIsIn,
    seekUnit,
    behindStart,
    beforeEnd,
    keep,
  }: MatcherFrame,
): (here: number) => X {
  /** The state that gives a slot its old value follows those that enter a step. */
  const restores = (slot: number) => entered.length + slot;
  const keepWay = (step: number): X => keep(get(at), entered.indexOf(step));

  /** Go on at `step` from the code of the entered step `here`. */
  const enter = (step: number, here: number): X =>
    step > here ? br(`step${step}`) : [...set(state, c(entered.indexOf(step))), ...br("run")];

  /** The match: its slots, counted from the start of the subject. A repeated name's group is behind the pattern's own. */
  const matched: X = [
    ...slotLocals.flatMap(
      (slot, i): X => [
        ...get(CAPTURES),
        ...c(i),
        ...sel({ kind: "i32" }, eq(get(slot), c(-1)), c(-1), sub(get(slot), get(OFFSET))),
        { op: "sequence.set", type: words },
      ],
    ),
    ...ret(c(1)),
  ];

  function split(index: number, here: number): X {
    const { a, b } = steps[index]!;
    const [firstOfA, firstOfB] = [firstUnits(steps, a), firstUnits(steps, b)];
    const looped = unitLoop(steps, index);
    if (looped) {
      const keepExit = firstOfB
        ? disjoint(looped, firstOfB)
          ? []
          : if_(inSet(firstOfB, unit), keepWay(b))
        : keepWay(b);
      // The units count as work: the loop starts from any way back again.
      const leave = [
        ...set(work, add(get(work), get(at))),
        ...(index === leading?.split ? set(leading.end, get(at)) : []),
        ...enter(b, here),
      ];
      // [^x]*x cannot stop early or backtrack inside its run. Count the
      // skipped units exactly as in the one-at-a-time loop.
      const delimiter = onlyUnit(firstOfB);
      const begin = set(work, sub(get(work), get(at)));
      if (delimiter !== undefined && onlyUnit(complement(looped)) === delimiter) {
        return [...begin, ...seekUnit(at, delimiter), ...leave];
      }
      return [
        ...begin,
        ...loop("units", [...if_(eqz(nextIsIn(looped)), leave), ...keepExit, ...inc(at), ...br("units")]),
      ];
    }
    if (firstOfA) {
      const skipA = if_(eqz(nextIsIn(firstOfA)), enter(b, here));
      if (!firstOfB) return [...skipA, ...keepWay(b), ...enter(a, here)];
      if (disjoint(firstOfA, firstOfB)) return [...skipA, ...enter(a, here)];
      return [...skipA, ...if_(inSet(firstOfB, unit), keepWay(b)), ...enter(a, here)];
    }
    const keepB = keepWay(b);
    return [...(firstOfB ? if_(nextIsIn(firstOfB), keepB) : keepB), ...enter(a, here)];
  }

  /** The units of the consuming steps from `first` up to `behind`, all or none. */
  function consume(first: number, behind: number): X {
    const count = behind - first;
    const accepted = steps
      .slice(first, behind)
      .flatMap((step, ahead) => [...set(unit, loadUnit(ahead)), ...brIf("fail", eqz(inSet(step.units!, unit)))]);
    return [...brIf("fail", gt(add(get(at), c(count)), get(end))), ...accepted, ...inc(at, count)];
  }

  function save(slot: number, index: number): X {
    const write = set(slotLocals[slot]!, get(at));
    // Nothing fails between the last step and the match, and the first steps write their slots on every attempt.
    const isLast = steps[index + 1]!.op === ReOp.MATCH;
    const isFirst =
      steps.slice(0, index).every(({ op }) => op === ReOp.SAVE) && !entered.some((s) => s > 0 && s <= index);
    return isLast || isFirst ? write : [...keep(get(slotLocals[slot]!), restores(slot)), ...write];
  }

  // No folding or code-point mode here. An empty, open or unmatched group
  // consumes nothing. On failure the usual backtrack restores the position.
  function backreference(group: number): X {
    const start = get(slotLocals[2 * group]!);
    const stop = get(slotLocals[2 * group + 1]!);
    return if_(lt(start, stop), [
      ...brIf("fail", gt(sub(stop, start), sub(get(end), get(at)))),
      ...set(unit, start),
      ...loop("compare", [
        ...brIf("fail", ne(unitAt(get(unit)), loadUnit())),
        ...inc(at),
        ...inc(unit),
        ...brIf("compare", lt(get(unit), stop)),
      ]),
    ]);
  }

  function step(index: number, here: number): X {
    const { op, a, b } = steps[index]!;
    switch (op) {
      case ReOp.SPLIT:
        return split(index, here);
      case ReOp.JMP:
        return enter(a, here);
      case ReOp.SAVE:
        return save(a, index);
      case ReOp.BACKREF:
        return backreference(a);
      case ReOp.BOL:
        return brIf("fail", a === 0 ? behindStart : unitIs(behindStart, -1, (local) => eqz(isLineTerminator(local))));
      case ReOp.EOL:
        return brIf("fail", a === 0 ? beforeEnd : unitIs(beforeEnd, 0, (local) => eqz(isLineTerminator(local))));
      case ReOp.WBOUND: {
        const [before, after] = [unitIs(behindStart, -1, isWordUnit), unitIs(beforeEnd, 0, isWordUnit)];
        return brIf("fail", a === 0 ? eq(before, after) : ne(before, after));
      }
      case ReOp.PROGRESS:
        return brIf("fail", eq(get(at), get(slotLocals[a]!)));
      case ReOp.CLEAR:
        return slotLocals
          .slice(a, b + 1)
          .flatMap((slot, offset) =>
            if_(ne(get(slot), c(-1)), [...keep(get(slot), restores(a + offset)), ...set(slot, c(-1))]),
          );
      default:
        return matched;
    }
  }

  return (here) => {
    const code: X = [];
    const next = entered.find((other) => other > here) ?? steps.length;
    for (let index = here; index < next; index++) {
      if (steps[index]!.units) {
        const first = index;
        while (index + 1 < next && steps[index + 1]!.units) index++;
        code.push(...consume(first, index + 1));
        continue;
      }
      code.push(...step(index, here));
      if ([ReOp.SPLIT, ReOp.JMP, ReOp.MATCH].includes(steps[index]!.op)) break;
    }
    return code;
  };
}
