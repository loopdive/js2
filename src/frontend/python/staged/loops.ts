// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Loops: run at compile time, or left as a loop of the residual program whose variables are found by trial. */
import { PythonCompileError, refuse } from "../diagnostics.js";
import type { Expression, Node, Statement, StatementOf } from "../syntax.js";
import { Joiner } from "./branches.js";
import { Ended, Raised } from "./errors.js";
import type { Evaluator, Live, LoopSource } from "./evaluator.js";
import { truthOf, evaluate } from "./expressions.js";
import type { Change, Heap, Mark } from "./heap.js";
import { lengthOf } from "./operators.js";
import { iteratorOf } from "./iteration.js";
import type { Scope } from "./scope.js";
import { type Completion, runStatements } from "./statements.js";
import { assign } from "./targets.js";
import {
  Cells,
  DictCells,
  type Dynamic,
  Instance,
  int,
  isSame,
  isScalar,
  type Range,
  type Scalar,
  type ScalarType,
  tuple,
  typeName,
  type Unclear,
  type Value,
} from "./values.js";

/** How many passes of a loop become code one behind the other where the loop itself cannot stay. */
const MAX_COPIES = 1000;
const MAX_PASSES = 1_000_000;
/** After so many trials the variables of a loop have to be found: each trial finds at least one more. */
const MAX_TRIALS = 50;

type Pass = () => Completion;

/** Undefined: the loop is over. */
type NextPass = (index: number) => Pass | undefined;

/** A loop of the residual program, which starts with the pass `from` of the known ones. */
type Rest = (from: number) => void;

export function runFor(run: Evaluator, scope: Scope, at: StatementOf<"for">): Completion {
  const given = evaluate(run, scope, at.iterable);
  const iterable = given.kind === "instance" ? iteratorOf(run, given, at.iterable) : given;
  const pass = (value: Value): Completion => {
    assign(run, scope, at.target, value);
    return runStatements(run, scope, at.body);
  };
  if (iterable.kind === "dynamic") return overList(run, iterable, at, pass);
  if (iterable.kind !== "range") {
    if (run.live && iterable.kind === "list") {
      const items = iterable;
      const next: NextPass = (index) => {
        const value = items.items[index];
        return value && (() => pass(value));
      };
      return repeatedLive(run, run.live, scope, at, next, { items });
    }
    const values = iteratorOf(run, iterable, at.iterable);
    return repeated(run, scope, at, () => {
      const value = values.next(at);
      return value && (() => pass(value));
    });
  }
  const length = lengthOf(run, iterable, at.iterable);
  const rest: Rest = (from) => overRange(run, startingAt(run, iterable, from, at), at, pass);
  if (length.kind !== "int") return rest(0) as undefined;
  const { start, step } = iterable as { readonly start: { value: number }; readonly step: { value: number } };
  return repeated(
    run,
    scope,
    at,
    (index) => (index < length.value ? () => pass(int(start.value + index * step.value)) : undefined),
    rest,
    { range: { start: start.value, step: step.value, length: length.value } },
  );
}

export function runWhile(run: Evaluator, scope: Scope, at: StatementOf<"while">): Completion {
  const { residual } = run;
  const rest = (): void =>
    loop(
      run,
      at,
      (body) => ({ kind: "while", condition: residual.make({ kind: "bool", value: true }), body }),
      () => {
        const mark = run.heap.mark();
        const condition = truthOf(run, scope, at.condition);
        if (run.heap.changesSince(mark).length)
          refuse("a condition that changes something in a loop that stays is not supported", at.condition);
        const leave = residual.inside(() => residual.emit({ kind: "break" }));
        residual.emit({
          kind: "if",
          condition: residual.make({ kind: "not", operand: residual.of(condition) }),
          then: leave,
          otherwise: [],
        });
        return runStatements(run, scope, at.body);
      },
    );
  let isOver = false;
  return repeated(
    run,
    scope,
    at,
    () =>
      isOver
        ? undefined
        : () => {
            const condition = truthOf(run, scope, at.condition);
            if (condition.kind !== "bool") return refuse("a condition known only at run time", at);
            isOver = !condition.value;
            return isOver ? undefined : runStatements(run, scope, at.body);
          },
    rest,
    {},
  );
}

/** Run a loop whose passes are known. The first pass that leaves code makes it a loop of the residual program, if there is one. */
function repeated(
  run: Evaluator,
  scope: Scope,
  at: StatementOf<"for" | "while">,
  next: NextPass,
  rest?: Rest,
  source?: LoopSource,
): Completion {
  if (run.live) return repeatedLive(run, run.live, scope, at, next, source);
  const { heap, residual } = run;
  let copies = 0;
  for (let index = 0; index < MAX_PASSES; index++) {
    const pass = next(index);
    if (!pass) return undefined;
    const mark = heap.mark();
    const tried = trial(run, pass);
    if (tried.error instanceof Raised || tried.error instanceof Ended) {
      residual.append(tried.code);
      throw tried.error;
    }
    const canStay = rest && !copies && (tried.error !== undefined || next(index + 1));
    if (canStay && (tried.code.length || tried.error instanceof PythonCompileError)) {
      heap.undoTo(mark);
      const left = trial(run, () => rest(index) as undefined);
      if (!(left.error instanceof PythonCompileError)) {
        residual.append(left.code);
        if (left.error) throw left.error;
        return undefined;
      }
      heap.undoTo(mark);
      if (tried.error) throw left.error;
      pass();
      copies++;
    } else {
      residual.append(tried.code);
      if (tried.code.length) copies++;
      if (tried.error) throw tried.error;
    }
    if (copies > MAX_COPIES) refuse("a loop that runs at compile time leaves too much code", at);
    if (tried.end === "break") return undefined;
    if (tried.end && tried.end !== "continue") return tried.end;
  }
  return refuse("a loop at compile time has too many passes", at);
}

function repeatedLive(
  run: Evaluator,
  live: Live,
  scope: Scope,
  at: StatementOf<"for" | "while">,
  next: NextPass,
  source: LoopSource | undefined,
): Completion {
  const watch = source && live.tier?.watch(at, scope, source, run.callsLeft);
  for (let index = 0; ; index++) {
    live.proceed(at);
    for (let skipped = watch?.skip(index); skipped; skipped = watch!.skip(index)) {
      if (skipped.over) return skipped.over.end;
      index = skipped.index;
    }
    const pass = next(index);
    if (!pass) return undefined;
    const end = pass();
    if (end === "break") return undefined;
    if (end && end !== "continue") return end;
  }
}

function trial(
  run: Evaluator,
  pass: Pass,
): { readonly code: Statement[]; readonly end?: Completion; readonly error?: unknown } {
  let end: Completion;
  let error: unknown;
  const code = run.residual.inside(() => {
    try {
      end = pass();
    } catch (thrown) {
      error = thrown;
    }
  });
  return error === undefined ? { code, end } : { code, error };
}

function startingAt(run: Evaluator, range: Range, index: number, at: Node): Range {
  const { start, step } = range;
  if (!index) return range;
  if (start.kind !== "int" || step.kind !== "int") return refuse("this range is not supported", at);
  return { ...range, start: int(start.value + index * step.value) };
}

function overRange(run: Evaluator, { start, stop, step }: Range, at: Node, pass: (value: Value) => Completion): void {
  const { residual } = run;
  const count = residual.fresh("int");
  const iterable = residual.call(
    "range",
    [start, stop, step].map((bound) => residual.of(bound)),
  );
  loop(
    run,
    at,
    (body) => ({ kind: "for", target: residual.name(count.name), iterable, body }),
    () => pass(count),
  );
}

function overList(run: Evaluator, list: Dynamic, at: Node, pass: (value: Value) => Completion): undefined {
  const { residual } = run;
  const item = residual.fresh(elementType(list));
  const iterable = residual.of(list);
  loop(
    run,
    at,
    (body) => ({ kind: "for", target: residual.name(item.name), iterable, body }),
    () => pass(item),
  );
}

/** Run `pass` for each item of a list of the residual program. */
export const overAll = (run: Evaluator, list: Dynamic, at: Node, pass: (item: Value) => void): void => {
  overList(run, list, at, (item) => {
    pass(item);
    return undefined;
  });
};

export const elementType = ({ type }: Dynamic): ScalarType => type.slice(5, -1) as ScalarType;

type LoopStatement = Parameters<Evaluator["residual"]["emit"]>[0];

/** A place that the passes of a loop change, with what is there at the start of each. */
interface Head {
  readonly cells: Cells;
  readonly name: string;
  /** Unclear where the first pass finds None and the next one an object: the program has to set it before it reads it. */
  value: Value | Unclear;
}

/**
 * A loop of the residual program. What a pass changes is a variable of it, so its first value may not be taken for a
 * constant: passes are tried until each value at the end of one fits what its start assumed.
 */
function loop(run: Evaluator, at: Node, statement: (body: Statement[]) => LoopStatement, pass: Pass): void {
  const { heap, residual } = run;
  const start = run.memory?.begin(at);
  const heads: Head[] = [];
  const joiner = new Joiner(run);
  for (let trials = 0; trials < MAX_TRIALS; trials++) {
    const mark = heap.mark();
    for (const { cells, name, value } of heads) heap.set(cells, name, value);
    const inner = heap.mark();
    let isStable = true;
    let first: readonly Change[] = [];
    const code = residual.inside(() => {
      const { newest } = residual;
      if (!reachesEnd(run, at, pass)) return;
      const changes = heap.changesSince(inner);
      // A module that the pass imported runs again for the next one who asks for it.
      first = changes.filter(({ before, after }) => !before && after?.kind !== "module");
      requireSameKeys(heap, inner, changes, at);
      isStable = joinEnds(run, joiner, heads, changes, start && { start, newest }, at);
      if (isStable) assignNext(run, joiner);
    });
    heap.undoTo(mark);
    if (!isStable) continue;
    for (const { variable, left } of joiner.pairs) residual.assign(variable, residual.of(left));
    residual.emit(statement(code));
    for (const { cells, name, value } of heads) heap.set(cells, name, value);
    for (const { cells, name } of first)
      heap.blur(cells, name, `'${name}' needs a value before this loop, because it is used behind it`, at);
    return;
  }
  refuse("the values that this loop changes cannot be found", at);
}

/** Whether control gets behind `pass`; if not, its code ends with the exception. */
function reachesEnd(run: Evaluator, at: Node, pass: Pass): boolean {
  try {
    const end = pass();
    if (end && end !== "continue") refuse("'break' and 'return' in a loop that stays are not supported", at);
    return true;
  } catch (error) {
    if (error instanceof Raised) run.raiseLater(error);
    else if (!(error instanceof Ended)) throw error;
    return false;
  }
}

function requireSameKeys(heap: Heap, start: Mark, changes: readonly Change[], at: Node): void {
  for (const { cells } of changes)
    if (cells instanceof DictCells && !heap.hasOrderOf(cells, start))
      refuse("other keys of a dict in a loop that stays are not supported", at);
}

/** Make the start of each pass fit the end of this one, too; answer whether it did already. */
function joinEnds(
  run: Evaluator,
  joiner: Joiner,
  heads: Head[],
  changes: readonly Change[],
  memory: PassMemory | undefined,
  at: Node,
): boolean {
  joiner.startPass();
  for (const { cells, name, before } of changes)
    if (before && before.kind !== "unclear" && !heads.some((each) => each.cells === cells && each.name === name))
      heads.push({ cells, name, value: before });
  let isStable = true;
  const endOf = ({ cells, name }: Head): Value =>
    cells.get(name) ?? refuse(`'${name}' has no value in the next pass`, at);
  for (const head of heads) {
    const { name, value } = head;
    if (value.kind === "unclear" || (value.kind === "none") === (endOf(head).kind === "none")) continue;
    const detail = `'${name}' is None in some passes of this loop: give it a value before it is used`;
    head.value = { kind: "unclear", detail, at };
    isStable = false;
  }
  const clear = heads.filter((head): head is Head & { value: Value } => head.value.kind !== "unclear");
  const ends = clear.map(endOf);
  const settled = memory ? settle(run, memory, clear, ends, at) : ends;
  clear.forEach((head, index) => {
    const joined = joiner.join(head.value, settled[index]!, `'${head.name}'`, at);
    isStable &&= isSame(joined, head.value);
    head.value = joined;
  });
  return isStable;
}

interface PassMemory {
  /** Where the memory of the loop starts. */
  readonly start: Value;
  /** The newest variable before the pass. */
  readonly newest: number;
}

/** `ends` with their tensors at the start of the memory of the loop, where the next pass does not write. */
function settle(
  run: Evaluator,
  { start, newest }: PassMemory,
  heads: readonly { readonly value: Value }[],
  ends: readonly Value[],
  at: Node,
): readonly Value[] {
  const kept = new Set<Instance>();
  const storages = new Set<string>();
  const collect = (value: Value, head: Value | undefined): void => {
    if (head && isSame(value, head)) return;
    if (value.kind === "tuple") for (const item of value.items) collect(item, undefined);
    else if (value.kind === "instance" && value.type.isValue && !kept.has(value)) {
      const storage = run.memory!.storageOf(value);
      // Moved, it would no longer share its elements with the other one.
      if (!run.residual.isNewer(storage, newest) || storages.has(storage.name))
        refuse("a loop that stays can only go on with tensors that it has made and nothing else holds", at);
      storages.add(storage.name);
      kept.add(value);
    }
  };
  ends.forEach((value, index) => collect(value, heads[index]!.value));
  const moved = run.memory!.settle(start, [...kept], at);
  const places = new Map([...kept].map((value, index) => [value, moved[index]!]));
  const replaced = (value: Value): Value =>
    value.kind === "tuple"
      ? tuple(value.items.map(replaced))
      : (value.kind === "instance" && places.get(value)) || value;
  return ends.map(replaced);
}

/** All variables change at once: none may be read behind its assignment. */
function assignNext({ residual }: Evaluator, { pairs }: Joiner): void {
  const names = new Set(pairs.map(({ variable }) => variable.name));
  const changing = pairs.filter(({ variable, right }) => !isSame(variable, right));
  const next = changing.map(
    ({ variable, right }): Scalar =>
      right.kind === "dynamic" && names.has(right.name)
        ? (residual.hold(variable.type as ScalarType, residual.of(right)) as Scalar)
        : right,
  );
  changing.forEach(({ variable }, index) => residual.assign(variable, residual.of(next[index]!)));
}

/** `[element(item) for item in values]`, where `values` belongs to the residual program. */
export function collected(
  run: Evaluator,
  values: Expression,
  item: Dynamic,
  at: Node,
  element: (item: Value) => Value,
): Dynamic {
  const { heap, residual } = run;
  const result = { kind: "dynamic", name: residual.fresh("int").name } as const;
  const mark = heap.mark();
  let type: ScalarType | undefined;
  const body = residual.inside(() => {
    const value = element(item);
    if (!isScalar(value) || typeName(value) === "bool")
      return refuse(`a list of ${typeName(value)} known only at run time is not supported`, at);
    type = typeName(value) as ScalarType;
    const append = residual.make({ kind: "attribute", object: residual.name(result.name), name: "append" });
    const call = residual.make({ kind: "call", callee: append, args: [residual.of(value)], keywords: [] });
    residual.emit({ kind: "expression", value: call });
  });
  if (heap.changesSince(mark).some(({ before }) => before))
    refuse("a comprehension that changes something is not supported", at);
  heap.undoTo(mark);
  const { position } = residual;
  residual.emit({
    kind: "assign",
    target: residual.name(result.name),
    annotation: { kind: "list", element: { kind: "name", name: type!, position }, position },
    value: residual.make({ kind: "list", elements: [] }),
  });
  residual.emit({ kind: "for", target: residual.name(item.name), iterable: values, body });
  return { ...result, type: `list[${type as Exclude<ScalarType, "bool">}]` };
}
