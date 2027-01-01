// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Loops: run at compile time, or left as a loop of the residual program whose variables are found by trial. */
import { PythonCompileError, refuse } from "../diagnostics.js";
import type { Expression, Node, Statement, StatementOf } from "../syntax.js";
import { contentOf, Joiner } from "./branches.js";
import {
  behindLoop,
  type Completion,
  leavesLoop,
  type Mixed,
  mixed,
  placeholder,
  resumed,
  simplest,
} from "./completions.js";
import { Ended, NeedsFirstPass, Raised } from "./errors.js";
import type { Evaluator, Live, LoopMemory, LoopSource } from "./evaluator.js";
import { truthOf, evaluate } from "./expressions.js";
import type { Change, Heap, Mark } from "./heap.js";
import { needsExactRange } from "./ranges.js";
import { iteratorOf, knownLength, MAX_PASSES } from "./iteration.js";
import type { Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import { assign } from "./targets.js";
import {
  Cells,
  DictCells,
  type Dynamic,
  Instance,
  type LaterList,
  type Places,
  int,
  isSame,
  isComplex,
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
/** The same where each pass stands in the code of the one before. */
const MAX_NESTED = 100;
/** How many passes may run ahead of a loop: the first one can change a number into one of a library. */
const MAX_AHEAD = 2;
/** After so many trials the variables of a loop have to be found: each trial finds at least one more. */
const MAX_TRIALS = 50;

type Pass = () => Completion;

/** Undefined: the loop is over. */
type NextPass = (index: number) => Pass | undefined;

/** A loop of the residual program, which starts with the pass `from` of the known ones. */
type Rest = (from: number) => Completion;

/** A loop that the program has written, which a session can compile. */
interface Hot {
  readonly scope: Scope;
  readonly at: StatementOf<"for" | "while">;
}

type HotSource = Hot & LoopSource;

export function runLoop(run: Evaluator, scope: Scope, at: StatementOf<"for" | "while">): Completion {
  const { otherwise } = at;
  const end = at.kind === "for" ? runFor(run, scope, at) : runWhile(run, scope, at);
  return behindLoop(run, end, otherwise.length ? () => runStatements(run, scope, otherwise) : undefined, at);
}

function iterationBody(run: Evaluator, scope: Scope, at: StatementOf<"for" | "while">): Completion {
  const end = runStatements(run, scope, at.body);
  if (!end || end === "continue") {
    run.monitorLine?.(scope, at);
    run.trace?.(scope, at, "line");
  }
  return end;
}

function runFor(run: Evaluator, scope: Scope, at: StatementOf<"for">): Completion {
  return overValues(
    run,
    evaluate(run, scope, at.iterable),
    at.iterable,
    (value) => {
      assign(run, scope, at.target, value);
      return iterationBody(run, scope, at);
    },
    { scope, at },
  );
}

/** A loop over `values`. The answer says how its last pass ended. */
export function overValues(
  run: Evaluator,
  values: Value,
  at: Node,
  pass: (value: Value) => Completion,
  hot?: Hot,
): Completion {
  if (values.kind === "list" && !values.known) return overList(run, values.content as LaterList, at, pass);
  if (values.kind === "range" && !needsExactRange(values)) return overKnownRange(run, values, at, pass, hot);
  if (run.live && hot && values.kind === "list") {
    const next: NextPass = (index) => {
      const value = values.known![index];
      return value && (() => pass(value));
    };
    return repeatedLive(run, run.live, at, next, { ...hot, items: values });
  }
  const iterator = iteratorOf(run, values, at);
  if (iterator.places && !iterator.places.isKnown) return overPlaces(run, iterator.places, at, pass);
  return repeated(run, at, () => {
    const value = iterator.next(at);
    return value && (() => pass(value));
  });
}

function overKnownRange(
  run: Evaluator,
  range: Range,
  at: Node,
  pass: (value: Value) => Completion,
  hot: Hot | undefined,
): Completion {
  const length = knownLength(range);
  const rest: Rest = (from) => overRange(run, startingAt(run, range, from, at), at, pass);
  if (typeof length !== "number") return rest(0);
  const { start, step } = range as { readonly start: { value: number }; readonly step: { value: number } };
  return repeated(
    run,
    at,
    (index) => (index < length ? () => pass(int(start.value + index * step.value)) : undefined),
    rest,
    hot && { ...hot, range: { start: start.value, step: step.value, length } },
  );
}

function runWhile(run: Evaluator, scope: Scope, at: StatementOf<"while">): Completion {
  const { residual } = run;
  const rest = (): Completion => {
    let isEndless = false;
    return loop(
      run,
      at,
      (body) => ({ kind: "while", condition: residual.make({ kind: "bool", value: true }), body, otherwise: [] }),
      () => ({ hasPass: isEndless, isEndless }),
      () => {
        const mark = run.heap.mark();
        const condition = truthOf(run, scope, at.condition);
        if (run.heap.changesSince(mark).length)
          refuse("a condition that changes something in a loop that stays is not supported", at.condition);
        isEndless = condition.kind === "bool" && condition.value;
        if (!isEndless) leaveIf(run, residual.make({ kind: "not", operand: residual.of(condition) }));
        return iterationBody(run, scope, at);
      },
    );
  };
  let isOver = false;
  return repeated(
    run,
    at,
    () =>
      isOver
        ? undefined
        : () => {
            const condition = truthOf(run, scope, at.condition);
            if (condition.kind !== "bool") return refuse("a condition known only at run time", at);
            isOver = !condition.value;
            return isOver ? undefined : iterationBody(run, scope, at);
          },
    rest,
    { scope, at },
  );
}

/** Run a loop whose passes are known. One that leaves code makes it a loop of the residual program, if there is one. */
const repeated = (run: Evaluator, at: Node, next: NextPass, rest?: Rest, source?: HotSource): Completion =>
  run.live ? repeatedLive(run, run.live, at, next, source) : passesFrom(run, at, next, rest, 0, 0);

/** The passes from `index` on. `copies`: how many of those before it have left code. */
function passesFrom(
  run: Evaluator,
  at: Node,
  next: NextPass,
  rest: Rest | undefined,
  index: number,
  copies: number,
): Completion {
  const { heap, residual } = run;
  const commitLists = heap.listHistory();
  for (; index < MAX_PASSES; index++) {
    const pass = next(index);
    if (!pass) return undefined;
    const mark = heap.mark();
    const tried = trial(run, pass);
    if (tried.error instanceof NeedsFirstPass) throw tried.error;
    if (tried.error instanceof Raised || tried.error instanceof Ended) {
      residual.append(tried.code);
      throw tried.error;
    }
    const isAhead = index === 0 && !tried.error && run.firstPassAhead.has(at);
    const canStay =
      rest && !isAhead && copies < MAX_AHEAD && (tried.error !== undefined || isMixed(tried.end) || next(index + 1));
    if (canStay && (tried.code.length || tried.error instanceof PythonCompileError) && heap.canReplay(mark)) {
      heap.undoTo(mark);
      const left = trial(run, () => rest(index));
      if (!(left.error instanceof PythonCompileError)) {
        residual.append(left.code);
        if (left.error) throw left.error;
        return left.end;
      }
      heap.undoTo(mark);
      if (tried.error) throw left.error;
      tried.end = pass();
      copies++;
    } else {
      residual.append(tried.code);
      if (tried.code.length) copies++;
      if (tried.error) throw tried.error;
    }
    commitLists(mark);
    if (copies > MAX_COPIES) refuse("a loop that runs at compile time leaves too much code", at);
    const { end } = tried;
    if (isMixed(end)) {
      if (copies > MAX_NESTED) refuse("a loop that ends at a time known only at run time leaves too much code", at);
      return resumed(run, end, "continue", () => passesFrom(run, at, next, rest, index + 1, copies), at);
    }
    if (end && end !== "continue") return end;
  }
  return refuse("a loop at compile time has too many passes", at);
}

function repeatedLive(run: Evaluator, live: Live, at: Node, next: NextPass, source: HotSource | undefined): Completion {
  const watch = source && !run.tracing ? live.tier?.watch(source.at, source.scope, source, run.callsLeft) : undefined;
  for (let index = 0; ; index++) {
    live.proceed(at);
    for (let skipped = watch?.skip(index); skipped; skipped = watch!.skip(index)) {
      if (skipped.over) return skipped.over.end;
      index = skipped.index;
    }
    const pass = next(index);
    if (!pass) return undefined;
    const end = pass();
    if (end && end !== "continue") return end;
  }
}

const isMixed = (end: Completion): boolean => typeof end === "object" && end.kind === "mixed";

function trial(run: Evaluator, pass: Pass): { readonly code: Statement[]; end?: Completion; readonly error?: unknown } {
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

function overRange(run: Evaluator, range: Range, at: Node, pass: (value: Value) => Completion): Completion {
  const { residual } = run;
  const { start, stop, step } = range;
  const count = residual.fresh("int");
  if (start.kind === "int" && start.value === 0 && stop.kind === "int" && step.kind === "int" && step.value > 0)
    residual.counting.set(count.name, stop.value);
  const bounds = [start, stop, step].map((bound) =>
    bound.kind === "wide" ? refuse("a residual range requires scalar bounds", at) : residual.of(bound),
  );
  const hasPass = (knownLength(range) ?? 0) > 0;
  return overEach(run, residual.call("range", bounds), count, at, hasPass, pass);
}

const overList = (run: Evaluator, list: LaterList, at: Node, pass: (value: Value) => Completion): Completion =>
  overEach(run, run.residual.of(list), run.residual.fresh(list.element), at, false, pass);

/** The loop asks at each place whether it is over, because its passes can change that. */
function overPlaces(run: Evaluator, places: Places, at: Node, pass: (value: Value) => Completion): Completion {
  places.take(at);
  const { residual } = run;
  const everyPlace = residual.call("range", [residual.of(int(Number.MAX_SAFE_INTEGER))]);
  return overEach(run, everyPlace, residual.fresh("int"), at, false, (place) => {
    leaveIf(run, residual.of(places.isOver(place, at)));
    return pass(places.item(place, at));
  });
}

/** `for item in iterable` in the residual program. */
function overEach(
  run: Evaluator,
  iterable: Expression,
  item: Dynamic,
  at: Node,
  hasPass: boolean,
  pass: (item: Dynamic) => Completion,
): Completion {
  return loop(
    run,
    at,
    (body) => ({ kind: "for", target: run.residual.of(item), iterable, body, otherwise: [] }),
    () => ({ hasPass, isEndless: false }),
    () => pass(item),
  );
}

/** Let the residual program leave its loop. */
function leaveIf({ residual }: Evaluator, condition: Expression): void {
  const leave = residual.inside(() => residual.emit({ kind: "break" }));
  residual.emit({ kind: "if", condition, then: leave, otherwise: [] });
}

type LoopStatement = Parameters<Evaluator["residual"]["emit"]>[0];

/** What a pass can start with. */
type Clear = Value | LaterList;

/** A place that the passes of a loop change, with what is there at the start of each. */
interface Head {
  readonly cells: Cells;
  readonly name: string;
  /** Unclear where the first pass finds None and the next one an object: the program has to set it before it reads it. */
  value: Clear | Unclear;
}

/**
 * A loop of the residual program. What a pass changes is a variable of it, so its first value may not be taken for a
 * constant: passes are tried until each value at the end of one fits what its start assumed.
 */
function loop(
  run: Evaluator,
  at: Node,
  statement: (body: Statement[]) => LoopStatement,
  /** Asked behind a pass: whether there surely is one, and whether only the code of a pass can leave the loop. */
  traits: () => { readonly hasPass: boolean; readonly isEndless: boolean },
  pass: Pass,
): Completion {
  const { heap, residual } = run;
  const starts = run.memories.map((memory) => memory.begin(at));
  const heads: Head[] = [];
  const joiner = new Joiner(run);
  const outcome = new Outcome();
  for (let trials = 0; trials < MAX_TRIALS; trials++) {
    const mark = heap.mark();
    for (const { cells, name, value } of heads) heap.set(cells, name, value);
    const inner = heap.mark();
    let isStable = true;
    let first: readonly Change[] = [];
    const code = residual.inside(() => {
      const { newest } = residual;
      const tried = reachesEnd(run, pass);
      if (!tried) return;
      const end = outcome.note(run, tried.end);
      const changes = heap.changesSince(inner);
      // A module that the pass imported runs again for the next one who asks for it.
      first = changes.filter(({ before, after }) => !before && after?.kind !== "module");
      requireSameKeys(heap, inner, changes, at);
      isStable = joinEnds(run, joiner, heads, changes, { starts, newest }, at);
      if (isStable && traits().hasPass) isStable = !startWithPlaceholders(heads, first);
      if (!isStable) return;
      assignNext(run, joiner);
      if (end) leaveIf(run, residual.of(leavesLoop(run, end)));
    });
    heap.undoTo(mark);
    if (!isStable) continue;
    for (const { variable, left } of joiner.pairs) residual.assign(variable, contentOf(residual, left));
    residual.emit(statement(code));
    for (const { cells, name, value } of heads) heap.set(cells, name, value);
    const loop = run.firstPassAhead.has(at) ? undefined : at;
    for (const { cells, name } of first)
      heap.blur(cells, name, `'${name}' needs a value before this loop, because it is used behind it`, at, loop);
    return outcome.behind(!traits().isEndless);
  }
  return refuse("the values that this loop changes cannot be found", at);
}

/** How the last pass of a loop ended, as variables that each pass changes. */
class Outcome {
  private readonly cells = new Cells([["way", int(0)]]);
  private ways: Mixed["ways"] = new Set();

  /** The same as `end`, if control does not simply go on with the next pass. */
  note({ heap }: Evaluator, end: Completion): Mixed | undefined {
    if (!end || end === "continue") return undefined;
    const all = mixed(end);
    heap.set(this.cells, "way", all.way);
    if (all.value) {
      if (!this.cells.peek("value")) this.cells.set("value", placeholder(all.value));
      heap.set(this.cells, "value", all.value);
    }
    this.ways = all.ways;
    return all;
  }

  /** For the code behind the loop. `ends`: it can end without a statement that leaves it. */
  behind(ends: boolean): Completion {
    const ways = [...this.ways].filter((way) => way === "break" || way === "return");
    if (!ends && !ways.length) throw new Ended();
    return simplest({
      kind: "mixed",
      way: this.cells.get("way") as Scalar,
      ways: new Set(ends ? [...ways, "end"] : ways),
      value: this.cells.get("value"),
    });
  }
}

/** Give what the first pass surely sets a value in front of it, which nothing reads; false if there is nothing. */
function startWithPlaceholders(heads: Head[], first: readonly Change[]): boolean {
  const found = first.flatMap(({ cells, name, after }): Head[] =>
    after && after.kind !== "unclear" && after.kind !== "later list" && isPlain(after)
      ? [{ cells, name, value: placeholder(after) }]
      : [],
  );
  heads.push(...found);
  return found.length > 0;
}

const isPlain = (value: Value): boolean =>
  isComplex(value) || isScalar(value) || (value.kind === "tuple" && value.items.every(isPlain));

/** How `pass` ends; undefined if control does not get behind it: then its code ends with the exception. */
function reachesEnd(run: Evaluator, pass: Pass): { readonly end: Completion } | undefined {
  try {
    return { end: pass() };
  } catch (error) {
    if (error instanceof Raised) run.raiseLater(error);
    else if (!(error instanceof Ended)) throw error;
    return undefined;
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
  memory: PassMemory,
  at: Node,
): boolean {
  joiner.startPass();
  for (const { cells, name, before } of changes)
    if (before && before.kind !== "unclear" && !heads.some((each) => each.cells === cells && each.name === name))
      heads.push({ cells, name, value: before });
  let isStable = true;
  const endOf = ({ cells, name }: Head): Clear => {
    const end = cells.peek(name) ?? refuse(`'${name}' has no value in the next pass`, at);
    return end.kind === "unclear" ? refuse(end.detail, end.at) : end;
  };
  for (const head of heads) {
    const { name, value } = head;
    if (value.kind === "unclear" || (value.kind === "none") === (endOf(head).kind === "none")) continue;
    const detail = `'${name}' is None in some passes of this loop: give it a value before it is used`;
    head.value = { kind: "unclear", detail, at };
    isStable = false;
  }
  const clear = heads.filter((head): head is Head & { value: Clear } => head.value.kind !== "unclear");
  const ends = clear.map(endOf);
  const settled = settle(run, memory, clear, ends, at);
  clear.forEach((head, index) => {
    const joined = joiner.joinIn(head.cells, head.value, settled[index]!, `'${head.name}'`, at);
    isStable &&= isSame(joined, head.value);
    head.value = joined;
  });
  return isStable;
}

interface PassMemory {
  /** Where the memory of the loop starts, for each of the evaluator's `memories`. */
  readonly starts: readonly Value[];
  /** The newest variable before the pass. */
  readonly newest: number;
}

/** `ends` with their tensors at the start of the memory of the loop, where the next pass does not write. */
function settle(
  run: Evaluator,
  { starts, newest }: PassMemory,
  heads: readonly { readonly value: Clear }[],
  ends: readonly Clear[],
  at: Node,
): readonly Clear[] {
  const kept = new Set<Instance>();
  const storages = new Set<string>();
  let owner: LoopMemory | undefined;
  const collect = (value: Clear, head: Clear | undefined): void => {
    if (head && isSame(value, head)) return;
    if (value.kind === "tuple") for (const item of value.items) collect(item, undefined);
    else if (value.kind === "instance" && !kept.has(value)) {
      const memory = run.memories.find((each) => each.owns(value));
      if (!memory) return;
      if (owner && memory !== owner) refuse("a loop that stays cannot go on with values of two libraries", at);
      owner = memory;
      const storage = memory.storageOf(value);
      // Moved, it would no longer share its elements with the other one.
      if (!run.residual.isNewer(storage, newest) || storages.has(storage.name))
        refuse("a loop that stays can only go on with tensors that it has made and nothing else holds", at);
      storages.add(storage.name);
      kept.add(value);
    }
  };
  ends.forEach((value, index) => collect(value, heads[index]!.value));
  // The libraries share the memory: one that keeps nothing would give back what the owner has just moved.
  const moved = run.memories.flatMap((memory, index) => {
    if (owner && memory !== owner) return [];
    // An import in the loop can register an arena after the entry marks.
    const start = starts[index] ?? refuse("a loop introduced a new tensor memory while it was running", at);
    return memory.settle(start, [...kept], at);
  });
  const places = new Map([...kept].map((value, index) => [value, moved[index]!]));
  const replaced = <T extends Clear>(value: T): T | Value =>
    value.kind === "tuple"
      ? tuple(value.items.map((item) => replaced(item)))
      : (value.kind === "instance" && places.get(value)) || value;
  return ends.map(replaced);
}

/** All variables change at once: none may be read behind its assignment. */
function assignNext({ residual }: Evaluator, { pairs }: Joiner): void {
  const names = new Set(pairs.map(({ variable }) => variable.name));
  const changing = pairs.filter(({ variable, right }) => !isSame(variable, right));
  const next = changing.map(({ right }) => {
    if (right.kind !== "dynamic" || !names.has(right.name)) return contentOf(residual, right);
    return residual.of(residual.hold(right.type, residual.of(right)));
  });
  changing.forEach(({ variable }, index) => residual.assign(variable, next[index]!));
}
