// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Two ways through the program: one of them is taken at compile time, or both become code whose results are joined. */
import { refuse } from "../diagnostics.js";
import type { Node, Statement } from "../syntax.js";
import { Ended, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import type { Change } from "./heap.js";
import {
  Cells,
  DictCells,
  type Dynamic,
  Instance,
  isSame,
  isScalar,
  type Scalar,
  type ScalarType,
  tuple,
  typeName,
  type Value,
} from "./values.js";

interface Pair {
  readonly variable: Dynamic;
  readonly left: Scalar;
  right: Scalar;
  /** The current pass of a loop has said what the next one starts with. */
  isFollowed?: boolean;
}

/** Values that are one of two at run time. What differs becomes a variable, the same one for the same two values. */
export class Joiner {
  readonly pairs: Pair[] = [];

  constructor(private readonly run: Evaluator) {}

  join(left: Value, right: Value, what: string, at: Node): Value {
    if (isScalar(left)) {
      // A variable of a loop holds whatever value of its type the next pass brings.
      const own = left.kind === "dynamic" && this.pairs.find(({ variable }) => variable.name === left.name);
      if (own && isScalar(right) && typeName(right) === left.type) return this.follow(own, right);
    }
    if (isSame(left, right)) return left;
    if (isScalar(left) && isScalar(right) && typeName(left) === typeName(right)) return this.variable(left, right);
    if (left.kind === "tuple" && right.kind === "tuple" && left.items.length === right.items.length)
      return { ...left, items: left.items.map((item, index) => this.join(item, right.items[index]!, what, at)) };
    if (left.kind === "instance" && right.kind === "instance" && left.type === right.type && left.type.isValue) {
      const joined = new Instance(left.type);
      for (const [name, value] of left.cells)
        joined.cells.set(name, this.join(value, right.cells.get(name)!, what, at));
      return joined;
    }
    return refuse(
      `${what} would be a value of type ${typeName(left)} or of type ${typeName(right)}, or one of two objects, depending on what is known only at run time`,
      at,
    );
  }

  /** Forget what the last pass of a loop brought. */
  startPass(): void {
    for (const pair of this.pairs) pair.isFollowed = false;
  }

  /** Values that were the same up to here share a variable. One that `next` tells apart gets its own. */
  private follow(pair: Pair, next: Scalar): Scalar {
    if (pair.isFollowed && !isSame(pair.right, next)) return this.variable(pair.left, next);
    pair.right = next;
    pair.isFollowed = true;
    return pair.variable;
  }

  private variable(left: Scalar, right: Scalar): Scalar {
    let pair = this.pairs.find((each) => isSame(each.left, left) && isSame(each.right, right));
    if (!pair) {
      pair = { variable: this.run.residual.fresh(typeName(left) as ScalarType), left, right };
      this.pairs.push(pair);
    }
    return pair.variable;
  }
}

interface Way<T> {
  readonly code: Statement[];
  readonly changes: readonly Change[];
  /** The keys of the dicts that changed. */
  readonly keys: ReadonlyMap<Cells, readonly string[]>;
  /** Undefined: control does not get to the end. */
  readonly end: { readonly result: T } | undefined;
}

function way<T>(run: Evaluator, make: () => T): Way<T> {
  const { heap, residual } = run;
  const mark = heap.mark();
  let end: Way<T>["end"];
  const code = residual.inside(() => {
    try {
      end = { result: make() };
    } catch (error) {
      if (error instanceof Raised) run.raiseLater(error);
      else if (!(error instanceof Ended)) throw error;
    }
  });
  const changes = heap.changesSince(mark);
  const dicts = changes.flatMap(({ cells }) => (cells instanceof DictCells ? [cells] : []));
  const keys = new Map(dicts.map((cells) => [cells, [...cells.keys()]]));
  heap.undoTo(mark);
  return { code, changes, keys, end };
}

/** Run `whenTrue` or `whenFalse`; `join` makes one result of two. */
export function branched<T>(
  run: Evaluator,
  condition: Scalar,
  whenTrue: () => T,
  whenFalse: () => T,
  at: Node,
  join: (joiner: Joiner, left: T, right: T) => T,
): T {
  if (condition.kind === "bool") return condition.value ? whenTrue() : whenFalse();
  const { residual } = run;
  const then = way(run, whenTrue);
  const otherwise = way(run, whenFalse);
  const joiner = new Joiner(run);
  let result: T | undefined;
  if (then.end && otherwise.end) {
    result = join(joiner, then.end.result, otherwise.end.result);
    joinChanges(run, joiner, then, otherwise, at);
  } else {
    const [reached] = [then, otherwise].filter(({ end }) => end);
    for (const { cells, name, after } of reached?.changes ?? [])
      if (after) run.heap.set(cells, name, after);
      else run.heap.delete(cells, name);
    for (const [cells, names] of reached?.keys ?? []) run.heap.reorder(cells, names);
    result = reached?.end?.result;
  }
  const ending = (side: "left" | "right") =>
    residual.inside(() => {
      for (const pair of joiner.pairs) residual.assign(pair.variable, residual.of(pair[side]));
    });
  residual.emit({
    kind: "if",
    condition: residual.of(condition),
    then: [...then.code, ...ending("left")],
    otherwise: [...otherwise.code, ...ending("right")],
  });
  if (!then.end && !otherwise.end) throw new Ended();
  return result as T;
}

/** Give each place that one of the ways changed the value it has behind both. */
function joinChanges(
  run: Evaluator,
  joiner: Joiner,
  { changes: left, keys: leftKeys }: Way<unknown>,
  { changes: right, keys: rightKeys }: Way<unknown>,
  at: Node,
): void {
  const keys = new Map(
    [...leftKeys.keys(), ...rightKeys.keys()].map((cells) => {
      const [one, two] = [leftKeys, rightKeys].map((names) => names.get(cells) ?? [...cells.keys()]);
      if (one!.length !== two!.length || one!.some((name, index) => name !== two![index]))
        refuse("a dict with other keys on one of two ways is not supported", at);
      return [cells, one!];
    }),
  );
  const valueIn = (changes: readonly Change[], cells: Cells, name: string): Change["after"] => {
    const change = changes.find((each) => each.cells === cells && each.name === name);
    return change ? change.after : cells.peek(name);
  };
  const joined = [...left, ...right].map(({ cells, name }) => {
    const [one, two] = [valueIn(left, cells, name), valueIn(right, cells, name)];
    const isClear = one && two && one.kind !== "unclear" && two.kind !== "unclear";
    const value = isClear ? joiner.join(one, two, `'${name}'`, at) : undefined;
    return { cells, name, value, hasNone: !one && !two };
  });
  for (const { cells, name, value, hasNone } of joined)
    if (value) run.heap.set(cells, name, value);
    else if (!hasNone) run.heap.blur(cells, name, `'${name}' has a value here only on one of two ways`, at);
    else if (cells.peek(name)) run.heap.delete(cells, name);
  for (const [cells, names] of keys) run.heap.reorder(cells, names);
}

export const chosen = (
  run: Evaluator,
  condition: Scalar,
  whenTrue: () => Value,
  whenFalse: () => Value,
  at: Node,
): Value =>
  branched(run, condition, whenTrue, whenFalse, at, (joiner, left, right) =>
    joiner.join(left, right, "this expression", at),
  );
