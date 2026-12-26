// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9597) Finds the assignments of literal keys that a constructor starts with, `this.a = a; this.b = 0;`, and tries them
// as one step (`wide-record-fills.ts`). Their values must be free of effects, so that all can be computed first.
import { globalGet, localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { FRESH_RECORD_OPERANDS } from "../../../shared/contracts/ordinary-record-layout.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { predicateUndefinedSource } from "./predicate-entries.js";
import { fillerType, fillGlobal, learnerType, wideFiller, wideFillLearner } from "./wide-record-fills.js";
import type { WideLayout } from "./wide-record-layout.js";

type Ops = readonly NeutralInstr[];

/** One or two assignments gain nothing over the writer of single keys. */
const MIN_WRITES = 3;
/** A run ends at the first group or assignment that brings it here: new records get room for up to 23 keys. */
const FULL = 19;

/** The operations of an assignment: the writer of a literal key, the tries of three and five keys, a type test. */
export interface AssignmentCalls {
  readonly write: number;
  readonly initializers: ReadonlySet<number>;
  readonly isOrdinary: number | undefined;
  readonly undefinedGlobal: number;
}

export interface Run {
  readonly start: number;
  readonly end: number;
  readonly receiver: number;
  readonly keys: readonly number[];
  readonly values: readonly Ops[];
  /** The definitions of locals between the assignments, which also run when the assignments do not. */
  readonly definitions: Ops;
}

const PURE: ReadonlySet<string | undefined> = new Set([
  "local.get",
  "global.get",
  "i32.const",
  "f64.const",
  "integer.box",
  "object.null",
  "value.null",
]);

const isLocalWrite = (op: NeutralInstr): op is Extract<NeutralInstr, { op: "local.set" | "local.tee" }> =>
  op.op === "local.set" || op.op === "local.tee";

/** Whether `ops` can read what a local of `written` had before them. */
function mayRead(ops: Ops, written: ReadonlySet<number>): boolean {
  const stale = new Set(written);
  for (const op of ops) {
    let reads = false;
    walkInstructionDag([op], (inner) => {
      reads ||= inner.op === "local.get" && stale.has(inner.index);
    });
    if (reads) return true;
    if (op.op === "local.set") stale.delete(op.index);
  }
  return false;
}

/** Reads a function from an instruction on for as long as it finds assignments to one receiver and pure definitions. */
class RunReader {
  readonly keys: number[] = [];
  readonly values: Ops[] = [];
  receiver: number | undefined;
  readonly definitions: NeutralInstr[] = [];
  /** What a local has, in terms of the locals at the start. */
  private readonly known = new Map<number, Ops>();
  /** The locals that the assignments use for themselves. */
  readonly scratch = new Set<number>();

  constructor(
    private readonly targetOf: (op: NeutralInstr | undefined) => number | undefined,
    private readonly isKey: (global: number) => boolean,
    private readonly isPure: (op: NeutralInstr | undefined) => boolean,
    private readonly calls: AssignmentCalls,
  ) {}

  /** The position behind what starts at `i`, undefined where the run ends. */
  next(ops: Ops, i: number): number | undefined {
    return this.group(ops, i) ?? this.assignment(ops, i) ?? this.definition(ops, i);
  }

  /** `ops` as values at the start of the run. */
  private atStart(ops: Ops): Ops | undefined {
    const out: NeutralInstr[] = [];
    for (const op of ops) {
      if (!this.isPure(op) || (op.op === "local.get" && this.scratch.has(op.index))) return;
      out.push(...((op.op === "local.get" && this.known.get(op.index)) || [op]));
    }
    return out;
  }

  private definition(ops: Ops, start: number): number | undefined {
    let end = start;
    while (this.isPure(ops[end])) end++;
    const write = ops[end];
    // Two instructions make one value only as a constant and its box.
    const single = end === start + 1 || (end === start + 2 && ops[end - 1]!.op === "integer.box");
    const value = single && write?.op === "local.set" ? this.atStart(ops.slice(start, end)) : undefined;
    if (!value || write?.op !== "local.set" || write.index === this.receiver) return;
    this.definitions.push(...ops.slice(start, end + 1));
    this.known.set(write.index, value);
    this.scratch.delete(write.index);
    return end + 1;
  }

  /** The try of several keys at once, with the single assignments in its other arm. */
  private group(ops: Ops, start: number): number | undefined {
    const at = start + FRESH_RECORD_OPERANDS + 2;
    const target = this.targetOf(ops[at]);
    const branch = ops[at + 1];
    if (target === undefined || !this.calls.initializers.has(target)) return;
    if (branch?.op !== "if" || branch.then.length || !branch.else) return;
    // Each operand is one instruction, so that nothing else is skipped with the call.
    if (!ops.slice(start, at).every((op) => op.op !== "integer.box" && this.isPure(op))) return;
    for (let i = 0; i < branch.else.length; ) {
      const end = this.assignment(branch.else, i);
      if (end === undefined) return;
      i = end;
    }
    return at + 2;
  }

  /** `receiver[key] = value`: a type test, the call of the writer or an error, and a result that nobody takes. */
  private assignment(ops: Ops, start: number): number | undefined {
    const [receiver, test, save, load, truth, write, drop] = ops.slice(start, start + 7);
    if (receiver?.op !== "local.get" || this.targetOf(test) !== this.calls.isOrdinary || save?.op !== "local.set")
      return;
    if (load?.op !== "local.get" || load.index !== save.index || truth?.op !== "if" || drop?.op !== "drop") return;
    if (write?.op !== "if" || receiver.index !== (this.receiver ?? receiver.index)) return;
    if (this.known.has(receiver.index) || this.scratch.has(receiver.index)) return;
    const call = write.then.findIndex((op) => this.targetOf(op) === this.calls.write);
    const [object, key] = write.then;
    if (call < 4 || object?.op !== "local.get" || object.index !== receiver.index || !key) return;
    const [literal] = this.atStart([key]) ?? [];
    // The last operand is the place of the key.
    const value = this.atStart(write.then.slice(2, call - 1));
    if (!value || literal?.op !== "global.get" || !this.isKey(literal.index)) return;
    if (!this.answersOnly(write.then.slice(call + 1)) || this.keys.includes(literal.index)) return;
    this.receiver = receiver.index;
    this.keys.push(literal.index);
    this.values.push(value);
    walkInstructionDag(ops.slice(start, start + 7), (op) => {
      if (!isLocalWrite(op)) return;
      this.scratch.add(op.index);
      this.known.delete(op.index);
    });
    return start + 7;
  }

  /** What follows a successful write only makes the result of the expression. */
  private answersOnly([branch, ...rest]: Ops): boolean {
    return (
      branch?.op === "if" && branch.then.length === 1 && rest.every((op) => isLocalWrite(op) || op.op === "local.get")
    );
  }
}

/** The first run of a function that is worth a step of its own. */
function findRun(body: Ops, reader: () => RunReader): Run | undefined {
  for (let start = 0; start < body.length; start++) {
    const run = reader();
    let end = start;
    let next = run.next(body, end);
    while (next !== undefined && run.keys.length < FULL) next = run.next(body, (end = next));
    if (run.receiver === undefined) continue;
    const { keys, values, receiver, definitions } = run;
    if (keys.length < MIN_WRITES || mayRead(body.slice(end), run.scratch)) return;
    return { start, end, receiver, keys, values, definitions };
  }
  return;
}

/** The run of each function that has one. */
export function assignmentRuns(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: WideLayout,
  calls: AssignmentCalls,
): readonly (Run | undefined)[] {
  if (calls.isOrdinary === undefined) return [];
  const targetOf = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const isKey = (global: number) => literalPropertyKey(mod.globals[global], d.hashedString);
  const isUndefined = predicateUndefinedSource(mod, calls.undefinedGlobal);
  const isPure = (op: NeutralInstr | undefined) => PURE.has(op?.op) || isUndefined(op);
  const reader = () => new RunReader(targetOf, isKey, isPure, calls);
  return mod.functions.map(({ body }) => findRun(body, reader));
}

/** Tries the run of every function as one step. `fixed` has the slots of the fixed keys. */
export function fillRecords<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  d: WideLayout,
  runs: readonly (Run | undefined)[],
  fixed: ReadonlyMap<number, number>,
): M {
  /** The fillers by the slots that they fill. */
  const fillers = new Map<string, { readonly slots: readonly (number | undefined)[]; readonly index: number }>();
  const slotsOf = (run: Run) => run.keys.map((key) => fixed.get(key));
  const widths = new Set<number>();
  for (const run of runs) {
    const slots = run && slotsOf(run);
    if (!slots) continue;
    widths.add(slots.length);
    if (!fillers.has(slots.join())) fillers.set(slots.join(), { slots, index: fillers.size });
  }
  if (!fillers.size) return mod;

  const firstType = indexPhysicalTypes(mod.types).entries.length;
  const firstFunction = mod.functions.length;
  const learner = fillers.size;
  const typeOf = new Map([...widths].map((width, i) => [width, firstType + i]));
  const helpers = [
    ...[...fillers.values()].map(({ slots }) => wideFiller(d, typeOf.get(slots.length)!, slots)),
    wideFillLearner(d, firstType + widths.size),
  ];
  const call = (helper: number): NeutralInstr => ({ op: "call", funcIdx: firstFunction + helper });
  const globals = [...mod.globals];
  const functions = mod.functions.map((fn, index): WasmFunction<NeutralInstr> => {
    const run = runs[index];
    if (!run) return fn;
    const { start, end, receiver, keys, values, definitions } = run;
    const fill = globalGet(globals.push(fillGlobal(d, keys)) - 1);
    const attempt: NeutralInstr[] = [
      ...[get(receiver), ...values.flat(), fill, call(fillers.get(slotsOf(run).join())!.index)],
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...definitions],
        else: [...fn.body.slice(start, end), get(receiver), fill, call(learner)],
      },
    ];
    return { ...fn, body: [...fn.body.slice(0, start), ...attempt, ...fn.body.slice(end)] };
  });
  return {
    ...mod,
    types: [...mod.types, ...[...widths].map((width) => fillerType(d, width)), learnerType(d)],
    globals,
    functions: [...functions, ...helpers],
  };
}
