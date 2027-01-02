// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How control leaves a block: known now, or by a number that the residual program has at the end of the block. */
import type { Node } from "../syntax.js";
import { branched, type Joiner } from "./branches.js";
import type { Evaluator } from "./evaluator.js";
import { compared } from "./scalars.js";
import {
  complex,
  isComplex,
  type Constant,
  float,
  int,
  isScalar,
  NONE,
  type Scalar,
  str,
  bool,
  tuple,
  typeName,
  type Value,
} from "./values.js";

/** In this order: what leaves only the pass of a loop comes before what leaves the loop. */
const WAYS = ["end", "continue", "break", "return"] as const;
type Way = (typeof WAYS)[number];

export interface Return {
  readonly kind: "return";
  readonly value: Value;
}

/** One of several ways, by its place in `WAYS`. */
export interface Mixed {
  readonly kind: "mixed";
  readonly way: Scalar;
  readonly ways: ReadonlySet<Way>;
  /** What is returned, or anything of the same type where control takes another way. */
  readonly value: Value | undefined;
}

/** Undefined: control gets to the end of the block. */
export type Completion = Return | "break" | "continue" | Mixed | undefined;

/** What `Mixed` says, for every completion. */
export function mixed(end: Completion): Mixed {
  if (typeof end === "object" && end.kind === "mixed") return end;
  const way = end === undefined ? "end" : typeof end === "string" ? end : "return";
  return {
    kind: "mixed",
    way: int(WAYS.indexOf(way)),
    ways: new Set([way]),
    value: typeof end === "object" ? end.value : undefined,
  };
}

/** The simplest completion that says the same. */
export function simplest(end: Mixed): Completion {
  const [way, other] = end.ways;
  if (other) return end;
  if (way === "return") return { kind: "return", value: end.value! };
  return way === "end" ? undefined : (way as "break" | "continue");
}

const EMPTY = { int: int(0), float: float(0), bool: bool(false), str: str("") } satisfies Record<string, Constant>;

/** A value of the type of `value` for a way where nothing reads it. */
export function placeholder(value: Value): Value {
  if (isComplex(value)) return complex(0, 0);
  if (isScalar(value)) return EMPTY[typeName(value) as keyof typeof EMPTY];
  return value.kind === "tuple" ? { ...value, items: value.items.map(placeholder) } : value;
}

export function joinCompletions(joiner: Joiner, left: Completion, right: Completion, at: Node): Completion {
  if (left === right) return left;
  const [one, two] = [mixed(left), mixed(right)];
  const [first, second] = [
    one.value ?? (two.value && placeholder(two.value)),
    two.value ?? (one.value && placeholder(one.value)),
  ];
  return simplest({
    kind: "mixed",
    way: joiner.join(one.way, two.way, "this way", at) as Scalar,
    ways: new Set([...one.ways, ...two.ways]),
    value: first && second && joiner.join(first, second, "what is returned", at),
  });
}

/** Whether control takes one of the ways up to `last`. */
const isUpTo = (run: Evaluator, { way, ways }: Mixed, last: Way): Scalar => {
  const limit = WAYS.indexOf(last);
  const holds = [...ways].map((each) => WAYS.indexOf(each) <= limit);
  if (holds.every((each) => each === holds[0])) return bool(holds[0]!);
  return compared(run.residual, "<=", way, int(limit))!;
};

/** Whether control leaves the loop with `end`. */
export const leavesLoop = (run: Evaluator, end: Mixed): Scalar =>
  compared(run.residual, "==", isUpTo(run, end, "continue"), bool(false))!;

/** `rest` where control took one of the ways up to `last`, else what `otherwise` makes of `end`. */
export function resumed(
  run: Evaluator,
  end: Completion,
  last: "end" | "continue",
  rest: () => Completion,
  at: Node,
  otherwise = (left: Completion): Completion => left,
): Completion {
  const all = mixed(end);
  const others = WAYS.slice(WAYS.indexOf(last) + 1).filter((way) => all.ways.has(way));
  const stays = (): Completion => otherwise(simplest({ ...all, ways: new Set(others) }));
  return branched(run, isUpTo(run, all, last), rest, stays, at, (joiner, left, right) =>
    joinCompletions(joiner, left, right, at),
  );
}

/** What the end of its last pass means for the code behind a loop with the `else` branch `otherwise`. */
export const behindLoop = (
  run: Evaluator,
  end: Completion,
  otherwise: (() => Completion) | undefined,
  at: Node,
): Completion =>
  otherwise ? resumed(run, end, "continue", otherwise, at, (left) => behindBreak(run, left)) : behindBreak(run, end);

/** The same without what a `break` says, which ends here. */
function behindBreak({ residual }: Evaluator, end: Completion): Completion {
  const { way, ways, value } = mixed(end);
  if (!ways.has("return")) return undefined;
  if (ways.size === 1) return end;
  const returns = residual.of(int(WAYS.indexOf("return")));
  const condition = residual.make({ kind: "comparison", operands: [residual.of(way), returns], operators: ["=="] });
  const next = residual.make({ kind: "conditional", condition, whenTrue: returns, whenFalse: residual.of(int(0)) });
  return { kind: "mixed", way: residual.hold("int", next), ways: new Set(["end", "return"]), value };
}

/** What a call gives whose function ends so. */
export function returned(joiner: Joiner, end: Completion, at: Node): Value {
  const { ways, value } = mixed(end);
  if (!value) return NONE;
  // Without a `return` at its end the function gives None.
  return ways.size === 1 ? value : joiner.join(value, NONE, "what is returned", at);
}
