// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where a recursion counts its depth, and how many bytes each time. A function that does not count is paid for by a
 * place that does:
 *
 *     a → b → c → a     only `a` counts, a frame of `a`, `b` and `c` each time
 *
 * The rule that all of this keeps: every cycle of calls that takes stack has a place that counts. Most functions are in
 * a cycle only because a property may have a getter, which can be any function. So these count:
 *
 * - a call that does not name its function, or that runs a {@link callHelpers helper}: the way of named calls up to it;
 * - the entry of a function that closes a cycle of named calls: the frames of that cycle;
 * - a named call that comes a much longer way than the shortest one, which is all that the calls behind it count.
 *
 * The other named calls stay as they are: counting there, too, made Acorn 4 to 10 % slower instead of 2 %.
 */
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { type Calls, VALUES } from "./call-targets.js";

type Graph = ReadonlyMap<number, readonly number[]>;

/** The most bytes that an entry counts for a cycle of small functions. One that takes more has more places. */
const SMALL_CYCLE = 384;

/**
 * The most bytes of a longer way that go uncounted. A function that many call is the runtime's, on its way to a getter
 * or a conversion that is hardly ever there, and its calls are the frequent ones.
 */
const uncounted = (callers: number): number => (callers < 8 ? SMALL_CYCLE : 1024);

export interface CountingPlaces {
  /** The bytes that a function counts at its entry. */
  readonly entries: ReadonlyMap<number, number>;
  /** The bytes that a call of `callee` counts, which is {@link VALUES} where it does not name its function. */
  readonly atCall: (caller: number, callee: number) => number | undefined;
}

/** `sizeOf`: the bytes of a function's own frame. */
export function countingPlaces(
  recursive: ReadonlySet<number>,
  { all, tail }: Calls,
  sizeOf: (index: number) => number,
): CountingPlaces {
  // A tail call ends the frame of its caller, and with it what that one counted for the functions it leads to.
  const replacing = new Set([...tail.values()].flatMap((callees) => [...callees]));
  const helpers = callHelpers(recursive, all, replacing);
  const counted = new Set([...endingUnnamed(tail), ...helpers]);
  const named = (index: number) => [...all.get(index)!].filter((to) => recursive.has(to) && !counted.has(to));
  const functions = [...recursive].filter((index) => index !== VALUES);
  const entries = new Map(
    strongComponents(functions, named)
      .filter((group) => group.length > 1 || named(group[0]!).includes(group[0]!))
      .flatMap((group) => [...cycleBreakers(group, named, sizeOf, replacing)]),
  );
  // A stretch of named calls begins with a function that a counted call can run. A helper is paid for by its callers.
  const starts = [...counted, ...all.get(VALUES)!].filter((index) => index !== VALUES);
  const begun = new Map(starts.map((index) => [index, helpers.has(index) ? 0 : sizeOf(index)]));
  const whole = shortestWays(begun, named, sizeOf);
  // One that counts its own frame leaves what lies in front of it to the calls behind it.
  const inFront = (index: number) => (whole.has(index) ? whole.get(index)! - sizeOf(index) : 0);
  const unpaid = new Map([...entries.keys()].map((index) => [index, inFront(index)]));
  const ways = shortestWays(new Map([...whole, ...unpaid]), named, sizeOf);
  const callers = callerCounts(all);
  const atCall = (caller: number, callee: number) => {
    if (!recursive.has(caller) || !recursive.has(callee)) return undefined;
    const way = ways.get(caller)!;
    if (helpers.has(callee)) return way + sizeOf(callee);
    // Nothing is left of the way in a helper, or behind an entry that counts it.
    if (counted.has(callee)) return way || undefined;
    const longer = way - (entries.has(callee) ? inFront(callee) : ways.get(callee)! - sizeOf(callee));
    return longer > uncounted(callers.get(callee)!) ? longer : undefined;
  };
  return { entries, atCall };
}

/** {@link VALUES} and the functions that give up their frame for a call that does not name its function. */
function endingUnnamed(tail: Calls["tail"]): ReadonlySet<number> {
  const ending = new Set([VALUES]);
  for (const callee of ending) for (const [caller, callees] of tail) if (callees.has(callee)) ending.add(caller);
  return ending;
}

/**
 * The functions that call one they do not name, and that only named calls run: their callers count for them, too, as only
 * those know the way.
 */
const callHelpers = (
  recursive: ReadonlySet<number>,
  all: Calls["all"],
  replacing: ReadonlySet<number>,
): ReadonlySet<number> =>
  new Set(
    [...recursive].filter(
      (index) =>
        index !== VALUES && all.get(index)!.has(VALUES) && !all.get(VALUES)!.has(index) && !replacing.has(index),
    ),
  );

function callerCounts(all: Calls["all"]): ReadonlyMap<number, number> {
  const callers = new Map<number, number>();
  for (const callees of all.values()) for (const to of callees) callers.set(to, (callers.get(to) ?? 0) + 1);
  return callers;
}

/** The fewest bytes on the stack in each function that those of `begun` lead to, with what each of them begins with. */
function shortestWays(
  begun: ReadonlyMap<number, number>,
  calledBy: (index: number) => readonly number[],
  sizeOf: (index: number) => number,
): ReadonlyMap<number, number> {
  const ways = new Map(begun);
  for (const [from] of ways) {
    for (const to of calledBy(from)) {
      const bytes = ways.get(from)! + sizeOf(to);
      if (bytes >= (ways.get(to) ?? Infinity)) continue;
      ways.delete(to);
      ways.set(to, bytes);
    }
  }
  return ways;
}

/** As many of `group`, whose calls form cycles, as it takes that each cycle has one, with the bytes that each counts. */
function cycleBreakers(
  group: readonly number[],
  calledBy: (index: number) => readonly number[],
  sizeOf: (index: number) => number,
  needed: ReadonlySet<number>,
): ReadonlyMap<number, number> {
  const breakers = new Set(group);
  const callees: Graph = new Map(group.map((index) => [index, calledBy(index).filter((to) => breakers.has(to))]));
  const callers = new Map(group.map((index): [number, number[]] => [index, []]));
  for (const [index, called] of callees) for (const to of called) callers.get(to)!.push(index);

  /** The most bytes on a way along `edges` through functions that are no breakers; infinite where one leads back. */
  const longest = (from: number, edges: Graph): number => {
    const known = new Map<number, number>();
    const beyond = (index: number): number => Math.max(0, ...edges.get(index)!.map(bytes));
    const bytes = (index: number): number => {
      if (breakers.has(index)) return 0;
      if (index === from) return Infinity;
      let most = known.get(index);
      if (most === undefined) known.set(index, (most = sizeOf(index) + beyond(index)));
      return most;
    };
    return beyond(from);
  };
  const candidates = group
    .filter((index) => !needed.has(index))
    .sort((a, b) => callers.get(b)!.length - callers.get(a)!.length);
  for (const index of candidates) {
    breakers.delete(index);
    if (longest(index, callers) + sizeOf(index) + longest(index, callees) > SMALL_CYCLE) breakers.add(index);
  }
  return new Map([...breakers].map((index) => [index, sizeOf(index) + longest(index, callees)]));
}
