// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9566) A loop whose passes several threads run at once, as the memory they share describes it. There is one at a time.
// The program's own thread opens it, runs passes like all the others and goes on when all passes are done. It never waits
// for a thread that has not taken any.

import { HELPERS_PRESENT, HELPERS_WANTED, LOOP_NUMBER } from "../../shared/contracts/loop-helpers-abi.js";
import type { AtomicOp, Instr, ValType } from "../../wasm/model/instructions.js";
import { call, get, I32, i32, I64, i64, loop, op, set, tee, when } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";
import { type FieldLayout, load, store } from "./record-layout.js";

/** What one thread writes and others read again and again lies in cache lines of its own. */
const LINE = 64;
/** An i64: the first pass that nobody has taken, and above it, at `LOOP_NUMBER`, the number of the loop. */
const TURN = LOOP_NUMBER - 4;
/** How many helpers sleep. */
export const ASLEEP = HELPERS_WANTED + 4;
/** By how much the counter of the loop has grown in all passes that are done. */
const DONE = 3 * LINE;
/** An f64, only for the program's own thread: the work of the loops that sleeping helpers have missed. */
const MISSED = DONE + 8;
/**
 * What stays the same while the loop is open. The first two are where its passes end and by how much the counter grows in
 * those that a thread takes at once. A thread may read them too late, when they belong to the next loop already, and learns
 * from `TURN` afterwards that it did. So they need atomic instructions, which every thread sees in the same order.
 */
const END = 4 * LINE;
const SHARE = END + 4;
/** The function that runs the passes, and what that takes. Only who has taken passes reads these. */
const FUNCTION = SHARE + 4;
const ARGUMENTS = FUNCTION + 8;
const ARGUMENT_SIZE = 8;

/** The first address behind the description of loops whose functions take up to `count` arguments. */
export const jobEnd = (count: number): number => ARGUMENTS + count * ARGUMENT_SIZE;

/** As the first pass that nobody has taken: no loop has such a pass, so there is none to take. */
const CLOSED = 0x7fff_ffffn;
/** The bits of `TURN` that say the first pass. */
const FIRST_PASS = 0xffff_ffffn;

/** A thread takes this part of its fair share at once: passes can take longer than others. */
const TURNS_PER_THREAD = 8;
/** But at least so many simple instructions. Otherwise the threads mostly wait for each other to take some. */
const LEAST_SHARE = 20_000;
/** Waking the helpers pays from about 0.2 ms of work (issue 8510): so many simple instructions, in one loop or several. */
const WORTH_WAKING = 600_000;
/** What the helpers have missed when they were woken. If they slept again before the next loop, that is to happen rarely. */
const PATIENCE = -10 * WORTH_WAKING;
/** A helper looks so many times for the next loop, about 0.1 ms, before it goes to sleep. */
const LOOKS = 50_000;

const atomic = (name: AtomicOp, address: number, ...operands: (readonly Instr[])[]): Instr[] => [
  i32(address),
  ...operands.flat(),
  { op: name, align: name.startsWith("i64") ? 3 : 2, offset: 0 },
];
const add = (address: number, count: readonly Instr[]): Instr[] => [
  ...atomic("i32.atomic.rmw.add", address, count),
  op("drop"),
];
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const MISSED_FIELD: FieldLayout = { storage: "f64", offset: MISSED };
const FUNCTION_FIELD: FieldLayout = { storage: "i32", offset: FUNCTION };
const argument = (type: ValType, index: number): FieldLayout => ({
  storage: type.kind as "i32" | "i64" | "f64",
  offset: ARGUMENTS + index * ARGUMENT_SIZE,
});

/** `__take_passes: [] -> [i64]`: the first pass that this thread is to run and, above it, the end of them. Zero: none. */
export const takePasses = (sink: ModuleSink): number =>
  sink.helper("__take_passes", [], [I64], [I64, I32, I32], () => {
    const [turn, rest, share] = [0, 1, 2];
    const taken = [get(turn), get(rest), op("i64.extend_i32_u"), op("i64.add")];
    return [
      loop([
        ...atomic("i64.atomic.load", TURN),
        set(turn),
        ...atomic("i32.atomic.load", END),
        get(turn),
        op("i32.wrap_i64"),
        op("i32.sub"),
        tee(rest),
        i32(0),
        op("i32.le_s"),
        when([i64(0n), op("return")]),
        ...atomic("i32.atomic.load", SHARE),
        set(share),
        get(rest),
        get(share),
        get(rest),
        get(share),
        op("i32.lt_s"),
        op("select"),
        set(rest),
        // Fails when another thread was faster, and when that loop is over and what was read belongs to the next one.
        ...atomic("i64.atomic.rmw.cmpxchg", TURN, [get(turn)], taken),
        get(turn),
        op("i64.eq"),
        when([
          ...[...taken, i64(32n), op("i64.shl")],
          ...[get(turn), i64(FIRST_PASS), op("i64.and"), op("i64.or")],
          op("return"),
        ]),
      ]),
      op("unreachable"),
    ];
  });

/** `[] -> []`: runs the passes that the local `taken` names. `run` gets what pushes the first one and their end. */
const runTaken = (taken: number, run: (passes: readonly Instr[]) => Instr[]): Instr[] => {
  const from = [get(taken), op("i32.wrap_i64")];
  const to = [get(taken), i64(32n), op("i64.shr_u"), op("i32.wrap_i64")];
  return [...run([...from, ...to]), ...add(DONE, [...to, ...from, op("i32.sub")])];
};

/**
 * A function that runs some passes of a loop, from its first parameter to its second, and answers 1. Its third is the step
 * of the loop's counter, and the fourth the work of the whole loop.
 */
export interface PassesFunction {
  readonly index: number;
  readonly params: readonly ValType[];
}

/** What `runWithHelpers` needs beside its parameters, and `helpOnce`. */
export const JOB_LOCALS: readonly ValType[] = [I64, I32, I32, I32];

/** `[] -> []`: sets `wakes` to whether the sleeping helpers are to be woken for a loop with `work`. */
function decideToWake(asleep: number, work: number, wakes: number): Instr[] {
  const count = (missed: readonly Instr[]): Instr[] => [i32(0), ...missed, ...store(MISSED_FIELD)];
  const missed = [i32(0), ...load(MISSED_FIELD)];
  return [
    get(asleep),
    when(
      [
        ...count([...missed, get(work), op("f64.add")]),
        ...[get(work), ...missed, op("f64.max"), f64(WORTH_WAKING), op("f64.ge")],
        tee(wakes),
        when(count([f64(PATIENCE)])),
      ],
      count([f64(0)]),
    ),
  ];
}

/**
 * `[] -> [i32]`, in a function with the parameters of `share`: runs all passes together with the helpers and answers 1, or
 * none and answers 0 when no helper is awake and waking them does not pay. `first` is the first of its `JOB_LOCALS`.
 */
export function runWithHelpers(sink: ModuleSink, share: PassesFunction, id: number, first: number): Instr[] {
  const [from, to, step, work] = [0, 1, 2, 3];
  const [taken, helpers, asleep, wakes] = [first, first + 1, first + 2, first + 3];
  const others = share.params.map((_, index) => get(index)).slice(2);
  const growth = [get(to), get(from), op("i32.sub")];
  const turns = [
    ...[get(helpers), i32(1), op("i32.add"), i32(TURNS_PER_THREAD), op("i32.mul"), op("f64.convert_i32_s")],
    ...[get(work), f64(LEAST_SHARE), op("f64.div"), op("f64.min"), op("i32.trunc_sat_f64_s"), i32(1), op("i32.add")],
  ];
  /** Says the first pass that nobody has taken. */
  const setTurn = (pass: readonly Instr[]): Instr[] =>
    atomic("i64.atomic.store", TURN, atomic("i64.atomic.load", TURN), [i64(~FIRST_PASS), op("i64.and")], pass);
  return [
    ...atomic("i32.atomic.load", HELPERS_PRESENT),
    set(helpers),
    ...atomic("i32.atomic.load", ASLEEP),
    set(asleep),
    ...decideToWake(asleep, work, wakes),
    ...[get(helpers), get(asleep), op("i32.gt_s"), get(wakes), op("i32.or"), op("i32.eqz")],
    when([i32(0), op("return")]),

    // No passes, but the stack for them: if it runs out, that happens before other threads work on the loop.
    ...[get(from), get(from), ...others, call(share.index), op("drop")],

    // Nobody can take a pass while the description changes.
    ...setTurn([i64((1n << 32n) | CLOSED), op("i64.add")]),
    ...[i32(0), i32(id), ...store(FUNCTION_FIELD)],
    ...atomic("i32.atomic.store", END, [get(to)]),
    ...atomic("i32.atomic.store", SHARE, [
      ...[...growth, get(step), op("i32.div_u"), ...turns, op("i32.div_u"), i32(1), op("i32.add")],
      ...[get(step), op("i32.mul")],
    ]),
    ...share.params.slice(2).flatMap((type, index) => [i32(0), get(index + 2), ...store(argument(type, index))]),
    ...atomic("i32.atomic.store", DONE, [i32(0)]),
    ...setTurn([get(from), op("i64.extend_i32_u"), op("i64.or")]),
    get(wakes),
    when([...atomic("memory.atomic.notify", LOOP_NUMBER, [i32(-1)]), op("drop")]),

    loop([
      call(takePasses(sink)),
      tee(taken),
      op("i64.eqz"),
      { op: "br_if", depth: 1 },
      ...runTaken(taken, (some) => [...some, ...others, call(share.index), op("drop")]),
    ]),
    loop([...atomic("i32.atomic.load", DONE), ...growth, op("i32.eq"), { op: "br_if", depth: 1 }]),
    i32(1),
  ];
}

/**
 * `[] -> [i32]`: waits for passes that nobody has taken and runs them, or sleeps until there may be some. Answers 0 when
 * there are more helpers than the host wants: then this one is to leave.
 */
export function helpOnce(take: number, passes: readonly PassesFunction[]): Instr[] {
  const [taken, looks, number, present] = [0, 1, 2, 3];
  const argumentsOf = (params: PassesFunction["params"]): Instr[] =>
    params.slice(2).flatMap((type, at) => [i32(0), ...load(argument(type, at))]);
  const run = (some: readonly Instr[]): Instr[] =>
    passes.reduceRight<Instr[]>(
      (otherwise, { index, params }, id) => [
        ...[i32(0), ...load(FUNCTION_FIELD), i32(id), op("i32.eq")],
        when([...some, ...argumentsOf(params), call(index), op("drop")], otherwise),
      ],
      [],
    );
  const isOneTooMany = [
    ...[...atomic("i32.atomic.load", HELPERS_PRESENT), tee(present)],
    ...[...atomic("i32.atomic.load", HELPERS_WANTED), op("i32.gt_s")],
  ];
  /** Only one of the helpers that see this may be the one that leaves. */
  const leaves = [
    ...atomic("i32.atomic.rmw.cmpxchg", HELPERS_PRESENT, [get(present)], [get(present), i32(1), op("i32.sub")]),
    ...[get(present), op("i32.eq")],
  ];
  return [
    loop([
      ...[...atomic("i32.atomic.load", LOOP_NUMBER), set(number)],
      ...[call(take), tee(taken), op("i64.eqz"), op("i32.eqz")],
      when([...runTaken(taken, run), i32(1), op("return")]),
      ...isOneTooMany,
      when([...leaves, when([i32(0), op("return")])]),
      ...[get(looks), i32(1), op("i32.add"), tee(looks), i32(LOOKS), op("i32.eq")],
      { op: "br_if", depth: 1 },
    ]),
    ...add(ASLEEP, [i32(1)]),
    ...[...atomic("memory.atomic.wait32", LOOP_NUMBER, [get(number)], [i64(-1n)]), op("drop")],
    ...add(ASLEEP, [i32(-1)]),
    i32(1),
  ];
}
