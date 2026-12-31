// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { successorsOf } from "../core/node-questions.js";
import {
  directUses,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { GrowingWords } from "../packed/growing-words.js";
import { readingOf } from "../packed/reading.js";
import { irValueTypes } from "./value-types.js";

type Call = { target: IrFunction; args: readonly IrValueId[]; result: IrValueId | null };

/** Resolve only unique nominal bindings with the declared parameter count. */
export function indexCallUnits(functions: readonly IrFunction[]) {
  const units = new Map<IrFunction["unitId"], IrFunction | undefined>();
  for (const fn of functions) units.set(fn.unitId, units.has(fn.unitId) ? undefined : fn);
  function unitOf(call: IrInstrCall) {
    const binding = call.target.binding;
    const target = binding.kind === "unit" ? units.get(binding.unitId) : undefined;
    return target?.params.length === call.args.length ? target : undefined;
  }
  return { units, unitOf };
}

// A shared dispatcher describes only the miss. Its return and escape
// facts cannot justify an unconditional substitution at the caller.
export function directTargets(functions: readonly IrFunction[]) {
  const { unitOf } = indexCallUnits(functions);
  return (call: IrInstrCall) => (call.sharedMethodArity === undefined ? unitOf(call) : undefined);
}

function callersOf(bodies: ReadonlyMap<IrFunction, { calls: readonly Call[] }>) {
  const callers = new Map<IrFunction, Set<IrFunction>>();
  for (const [fn, body] of bodies) {
    for (const { target } of body.calls) {
      const users = callers.get(target) ?? new Set();
      users.add(fn);
      callers.set(target, users);
    }
  }
  return callers;
}

/** Nothing says yet where a value comes from. */
const UNSET = -2;
/** It is no parameter, or not always the same one. */
const UNKNOWN = -1;
/** The end of a list of edges. */
const NO_EDGE = -1;

/** Where the values of a function come from: the position of a parameter, `UNKNOWN` or `UNSET`. */
class Origins {
  readonly calls: (Call & { result: IrValueId })[] = [];
  /** The node behind those of the values joins what the function returns. */
  readonly #returned: number;
  readonly #origins: Int32Array;
  /** The values that each value goes on to, as lists: where the one of a value starts in `#edges`. */
  readonly #firstEdge: Int32Array;
  /** For each edge the value it leads to and the next edge of its list. */
  readonly #edges = new GrowingWords();
  readonly #linkedCalls = new Set<Call>();
  /** Only a value with outgoing edges can carry an origin on to another value. */
  readonly #sources: number[] = [];
  readonly #changed: number[] = [];

  constructor(fn: IrFunction, types: ReturnType<typeof irValueTypes>, resolve: ReturnType<typeof directTargets>) {
    const packed = readingOf(fn);
    this.#returned = Math.max(packed.valueRange, fn.valueCount);
    this.#origins = new Int32Array(this.#returned + 1).fill(UNSET);
    this.#firstEdge = new Int32Array(this.#returned + 1).fill(NO_EDGE);
    fn.params.forEach(({ value }, position) => (this.#origins[value] = position));
    for (const instr of packed.inOrder()) this.#addInstruction(packed.sources[instr]!, types, resolve);
    this.#addTerminators(fn);
  }

  /** What the function returns. */
  get ofReturned(): number {
    return this.#origins[this.#returned]!;
  }

  #addInstruction(
    instr: IrInstr,
    types: ReturnType<typeof irValueTypes>,
    resolve: ReturnType<typeof directTargets>,
  ): void {
    if (instr.kind === "raw.wasm") this.#origins[this.#returned] = UNKNOWN;
    if (instr.kind === "early.return") {
      this.#flow(instr.value, this.#returned);
      return;
    }
    const target = instr.kind === "call" ? resolve(instr) : undefined;
    if (instr.kind === "call" && target) {
      if (instr.result !== null) this.calls.push({ target, args: instr.args, result: instr.result });
      return;
    }
    const { result } = instr;
    if (result === null) return;
    if (instr.kind === "if") {
      this.#flow(instr.thenValue, result);
      this.#flow(instr.elseValue, result);
    } else if (instr.kind === "select") {
      this.#flow(instr.whenTrue, result);
      this.#flow(instr.whenFalse, result);
    } else if (instr.kind === "coerce.to_externref" && isExternref(types.get(instr.value)))
      this.#flow(instr.value, result);
    else this.#origins[result] = UNKNOWN;
  }

  #addTerminators({ blocks }: IrFunction): void {
    const parameters = new Map(blocks.map(({ id, blockArgs }) => [id, blockArgs]));
    for (const { terminator } of blocks) {
      if (terminator.kind === "return")
        this.#flow(terminator.values.length === 1 ? terminator.values[0] : undefined, this.#returned);
      for (const { target, args } of successorsOf(terminator))
        parameters.get(target)?.forEach((parameter, position) => this.#flow(args[position], parameter));
    }
  }

  /** What `from` is may also be `to`. */
  #flow(from: IrValueId | null | undefined, to: number): void {
    if (from === null || from === undefined) {
      this.#origins[to] = UNKNOWN;
      return;
    }
    if (this.#firstEdge[from] === NO_EDGE) {
      this.#sources.push(from);
      this.#changed.push(from);
    }
    const edge = this.#edges.push(to);
    this.#edges.push(this.#firstEdge[from]!);
    this.#firstEdge[from] = edge;
  }

  /** Follows all values, with what `returnedBy` says of the functions that this one calls. */
  solve(returnedBy: (fn: IrFunction) => number): void {
    for (const call of this.calls) {
      const position = returnedBy(call.target);
      if (position === UNKNOWN) this.#merge(call.result, UNKNOWN);
      else if (position !== UNSET && !this.#linkedCalls.has(call)) {
        this.#linkedCalls.add(call);
        // An existing source may already have propagated to its other readers.
        const source = call.args[position]!;
        this.#flow(source, call.result);
        this.#merge(call.result, this.#origins[source]!);
      }
    }
    while (this.#changed.length > 0) this.#spread(this.#changed.pop()!);
  }

  /** Nothing leads to the values without an origin. Answers whether any goes on to others. */
  settleRest(): boolean {
    for (const value of this.#sources) if (this.#origins[value] === UNSET) this.#merge(value, UNKNOWN);
    return this.#changed.length > 0;
  }

  /** The same for what the function returns. */
  settleReturned(): boolean {
    if (this.ofReturned !== UNSET) return false;
    this.#origins[this.#returned] = UNKNOWN;
    return true;
  }

  #spread(value: number): void {
    const origin = this.#origins[value]!;
    const { at } = this.#edges;
    for (let edge = this.#firstEdge[value]!; edge !== NO_EDGE; edge = at[edge + 1]!) this.#merge(at[edge]!, origin);
  }

  #merge(value: number, incoming: number): void {
    const before = this.#origins[value]!;
    if (incoming === UNSET || before === UNKNOWN || before === incoming) return;
    this.#origins[value] = before === UNSET ? incoming : UNKNOWN;
    this.#changed.push(value);
  }
}

const isExternref = (type: IrType | undefined): boolean => type?.kind === "val" && type.val.kind === "externref";

/** The parameter, any explicit receiver included, that each function returns whatever path it takes. It never licenses
 * removing the call. A single parameter is a must-alias. Different inputs widen to unknown.
 * Propagate each callee's return position through its own call arguments,
 * keeping different callers separate even at recursive edges. */
export function preparedReturnedArguments(
  functions: readonly IrFunction[],
  typesOf: typeof irValueTypes = irValueTypes,
  resolve = directTargets(functions),
): ReadonlyMap<IrFunction, number> {
  const bodies = new Map<IrFunction, Origins>();
  for (const fn of functions) {
    // These functions cannot return one of their arguments directly. Their callers still see UNKNOWN.
    if (
      !fn.params.length ||
      fn.resultTypes.length !== 1 ||
      fn.asyncPlan ||
      fn.funcKind === "generator" ||
      fn.funcKind === "async"
    )
      continue;
    bodies.set(fn, new Origins(fn, typesOf(fn), resolve));
  }
  const callers = callersOf(bodies);
  const pending = new Set(bodies.keys());
  const askCallersOf = (fn: IrFunction): void => {
    for (const caller of callers.get(fn) ?? []) pending.add(caller);
  };
  const returnedBy = (fn: IrFunction): number => bodies.get(fn)?.ofReturned ?? UNKNOWN;
  const solveAll = (): void => {
    for (const fn of pending) {
      pending.delete(fn);
      const before = returnedBy(fn);
      bodies.get(fn)!.solve(returnedBy);
      if (returnedBy(fn) !== before) askCallersOf(fn);
    }
  };
  solveAll();
  // An ungrounded recursive cycle or a missing incoming definition gives no proof.
  for (const [fn, body] of bodies) {
    if (body.settleRest()) pending.add(fn);
    if (body.settleReturned()) askCallersOf(fn);
  }
  solveAll();

  const results = new Map<IrFunction, number>();
  for (const fn of bodies.keys()) if (returnedBy(fn) >= 0) results.set(fn, returnedBy(fn));
  return results;
}

/** Conservative reachability of a fresh argument's identity. `escapes` includes
 * publication, capture, throws and any unmodelled use. `returned` records
 * additional routes via a normal result, which are only relevant if the caller
 * uses that result. A negative proof requires checking every alias supplied
 * at the call site. It does not imply purity or eliminate identity checks. */
export interface PreparedParameterEscapes {
  readonly escapes: ReadonlySet<number>;
  readonly returned: ReadonlySet<number>;
}

const ESCAPE = 1;
const RETURN = 2;

function escapeBody(fn: IrFunction, resolve: ReturnType<typeof directTargets>) {
  // Reverse may-alias edges. All writes to a local slot can feed any read,
  // including loop re-entry, catch and finally. Slot nodes follow SSA ids.
  const inputs = new Map<number, Set<number>>();
  const flags = new Map<number, number>();
  const pending = new Set<number>();
  const calls: Call[] = [];
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  function mark(value: number, bits: number) {
    const old = flags.get(value) ?? 0;
    if ((old | bits) === old) return;
    flags.set(value, old | bits);
    pending.add(value);
  }
  function alias(result: number | null, source: number) {
    if (result === null) return;
    const values = inputs.get(result) ?? new Set<number>();
    if (values.has(source)) return;
    values.add(source);
    inputs.set(result, values);
    mark(source, flags.get(result) ?? 0);
  }
  function branch({ target, args }: IrBranch) {
    const params = blocks.get(target)?.blockArgs;
    args.forEach((value, i) => {
      const arg = params?.[i];
      if (arg === undefined) mark(value, ESCAPE);
      else alias(arg, value);
    });
  }
  function opaque() {
    for (const p of fn.params) mark(p.value, ESCAPE);
  }
  function visit(i: IrInstr) {
    switch (i.kind) {
      case "raw.wasm":
        return opaque();
      case "early.return":
        if (i.value !== null) mark(i.value, RETURN);
        return;
      case "call": {
        const target = resolve(i);
        if (!target) break;
        calls.push({ target, args: i.args, result: i.result });
        return;
      }
      case "slot.read":
        return alias(i.result, fn.valueCount + i.slotIndex);
      case "slot.write":
        return alias(fn.valueCount + i.slotIndex, i.value);
      case "if":
        alias(i.result, i.thenValue);
        return alias(i.result, i.elseValue);
      case "select":
        alias(i.result, i.whenTrue);
        return alias(i.result, i.whenFalse);
      case "coerce.to_externref":
      case "object.get":
      case "class.get":
        return alias(i.result, i.value);
      case "vec.get":
        return alias(i.result, i.vec);
      case "refcell.get":
        return alias(i.result, i.cell);
      case "closure.cap":
        return alias(i.result, i.self);
      case "object.set":
      case "class.set":
      case "vec.set":
        return mark(i.newValue, ESCAPE);
      case "refcell.set":
        return mark(i.value, ESCAPE);
      case "intrinsic":
        if (!i.provider && nonRetainingTests.has(i.id)) return;
        break;
      case "binary":
      case "unary":
      case "dyn.truthy":
      case "tag.test":
      case "vec.len":
      case "vec.set_length":
      case "memory.load":
      case "memory.store":
      case "memory.bulk":
      case "memory.grow":
      case "if.stmt":
      case "while.loop":
      case "for.loop":
        return;
    }
    // Includes closure captures, global and aggregate stores, unknown calls
    // and ordinary JS property operations that could execute user code.
    for (const value of directUses(i)) mark(value, ESCAPE);
  }
  if (fn.asyncPlan || fn.funcKind === "async" || fn.funcKind === "generator") opaque();
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) visit(packed.sources[instr]!);
  for (const { terminator } of fn.blocks) {
    if (terminator.kind === "return") for (const value of terminator.values) mark(value, RETURN);
    successorsOf(terminator).forEach(branch);
  }
  const escapes = new Set<number>();
  const returned = new Set<number>();
  function update(summaries: ReadonlyMap<IrFunction, PreparedParameterEscapes>) {
    const before = escapes.size + returned.size;
    for (const { target, args, result } of calls) {
      const summary = summaries.get(target)!;
      for (const index of summary.escapes) mark(args[index]!, ESCAPE);
      for (const index of summary.returned) alias(result, args[index]!);
    }
    for (const value of pending) {
      pending.delete(value);
      for (const source of inputs.get(value) ?? []) mark(source, flags.get(value)!);
    }
    fn.params.forEach(({ value }, index) => {
      const bits = flags.get(value) ?? 0;
      if (bits & ESCAPE) escapes.add(index);
      if (bits & RETURN) returned.add(index);
    });
    return before !== escapes.size + returned.size;
  }
  return { calls, update, summary: { escapes, returned } };
}

// js.extern.is_undefined can dispatch to a host provider before policy selection.
const nonRetainingTests = new Set([
  "js.value.is_string",
  "js.value.is_number",
  "js.value.is_function",
  "js.value.is_boolean",
  "js.value.to_boolean",
  "js.value.emulates_undefined",
  "js.value.strict_eq",
]);

/** Compute separately from must-alias facts: two possible returns are two
 * backward edges, even though neither is an unconditional identity result. */
export function preparedParameterEscapes(
  functions: readonly IrFunction[],
  resolve = directTargets(functions),
): ReadonlyMap<IrFunction, PreparedParameterEscapes> {
  const bodies = new Map(functions.map((fn) => [fn, escapeBody(fn, resolve)]));
  const results = new Map(functions.map((fn) => [fn, bodies.get(fn)!.summary]));
  const callers = callersOf(bodies);
  const pending = new Set(functions);
  for (const fn of pending) {
    pending.delete(fn);
    if (bodies.get(fn)!.update(results)) for (const caller of callers.get(fn) ?? []) pending.add(caller);
  }
  return results;
}
