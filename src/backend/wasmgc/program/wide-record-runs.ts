// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9597) Finds the assignments of literal keys that a constructor starts with, `this.a = a; this.b = 0;`, and tries them
// as one step (`wide-record-fills.ts`). Their values must be free of effects, so that all can be computed first.
import {
  globalGet,
  i32Const as n,
  i32If,
  ifEmpty,
  localGet as get,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { FRESH_RECORD_OPERANDS } from "../../../shared/contracts/ordinary-record-layout.js";
import type { GlobalDef, InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  type Packed,
  type PackedCode,
  type PackedStorage,
  packFunction,
  withReplacedRows,
} from "../../../wasm/physical/packed-code.js";
import { rowsBetween, writtenLocal } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { calleeIn, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { undefinedRows } from "./predicate-entries.js";
import { fillerType, fillGlobal, learnerType, wideFiller, wideFillLearner } from "./wide-record-fills.js";
import type { WideLayout } from "./wide-record-layout.js";

/** One or two assignments gain nothing over the writer of single keys. */
const MIN_WRITES = 3;
/** A run ends at the first group or assignment that brings it here: new records get room for up to 23 keys. */
const FULL = 19;

/** The operations of an assignment: the writer of a literal key, the tries of three and five keys, type tests. */
export interface AssignmentCalls {
  readonly write: number;
  readonly initializers: ReadonlySet<number>;
  readonly isOrdinary: number | undefined;
  readonly isProxy: number | undefined;
  readonly undefinedGlobal: number;
}

/** `start` and `end` are the first row and the row behind the last one. */
export interface Run {
  /** The lists around these rows, from the function's body to their own. */
  readonly lists: readonly number[];
  readonly start: number;
  readonly end: number;
  readonly receiver: number;
  readonly keys: readonly number[];
  /** The rows that compute each value. */
  readonly values: readonly (readonly number[])[];
  /** The definitions of locals between the assignments, which also run when the assignments do not. */
  readonly definitions: readonly number[];
  /** The test that the assignments begin with where the receiver may be a proxy or linked to one. */
  readonly proxyTest: number | undefined;
  /** The locals that the assignments write. */
  readonly scratch: ReadonlySet<number>;
}

const OPERANDS = new Set(["local.get", "global.get", "i32.const", "f64.const", "object.null", "value.null"]);

/** Whether the rows from `start` to `end` can read what a local of `written` had before them. */
function mayRead(code: PackedCode, start: number, end: number, written: ReadonlySet<number>): boolean {
  const stale = new Set(written);
  const readsStale = (row: number) => code.is(row, "local.get") && stale.has(code.word(row, 0));
  for (let row = start; row < end; row++) {
    if (code.someBelow([row], readsStale)) return true;
    if (code.is(row, "local.set")) stale.delete(code.word(row, 0));
  }
  return false;
}

/** What a {@link RunReader} has to know about the module. */
interface RunFacts {
  readonly code: PackedCode;
  readonly calls: AssignmentCalls;
  readonly calleeOf: (row: number) => number | undefined;
  readonly isKey: (global: number) => boolean;
  readonly isOperand: (row: number) => boolean;
  readonly booleanBox: number | undefined;
}

/**
 * Reads a function from a row on for as long as it finds assignments to one receiver and pure definitions. Each step
 * looks at rows before `end`.
 */
class RunReader {
  readonly keys: number[] = [];
  readonly values: (readonly number[])[] = [];
  receiver: number | undefined;
  proxyTest: number | undefined;
  readonly definitions: number[] = [];
  /** What a local has, in terms of the locals at the start. */
  private readonly known = new Map<number, readonly number[]>();
  /** Assignment scratch masks any preceding definition until a new one replaces it. */
  scratch = new Set<number>();

  constructor(private readonly facts: RunFacts) {}

  /** The row behind what starts at `row`, undefined where the run ends. */
  next(row: number, end: number): number | undefined {
    return this.group(row, end) ?? this.assignment(row, end) ?? this.definition(row, end);
  }

  /** One operand at the start of the run, optionally boxed. */
  private atStart(rows: readonly number[]): readonly number[] | undefined {
    const { code, isOperand, booleanBox, calleeOf } = this.facts;
    const [row, box] = rows;
    if (row === undefined || rows.length > 2 || !isOperand(row)) return;
    if (box !== undefined && !code.is(box, "integer.box")) {
      // Extend an existing fill only. Starting new ones for leading flags displaces other constructors' fixed keys.
      if (this.keys.length < MIN_WRITES || booleanBox === undefined || calleeOf(box) !== booleanBox) return;
      if (!code.is(row, "i32.const", 0) && !code.is(row, "i32.const", 1)) return;
    }
    if (!code.is(row, "local.get")) return rows;
    const local = code.word(row, 0);
    if (this.scratch.has(local)) return;
    const value = this.known.get(local);
    return value ? [...value, ...rows.slice(1)] : rows;
  }

  private definition(start: number, end: number): number | undefined {
    const { code } = this.facts;
    if (start + 1 >= end) return;
    const write = code.is(start + 1, "local.set") ? start + 1 : start + 2;
    if (write >= end || !code.is(write, "local.set")) return;
    const value = this.atStart(rowsBetween(start, write));
    const local = code.word(write, 0);
    if (!value || local === this.receiver) return;
    this.definitions.push(...rowsBetween(start, write + 1));
    this.known.set(local, value);
    this.scratch.delete(local);
    return write + 1;
  }

  /** The try of several keys at once, with the single assignments in its other arm. */
  private group(start: number, end: number): number | undefined {
    const { code, calls, calleeOf, isOperand } = this.facts;
    const at = start + FRESH_RECORD_OPERANDS + 2;
    if (at + 1 >= end || !code.is(at + 1, "if")) return;
    const target = calleeOf(at);
    if (target === undefined || !calls.initializers.has(target)) return;
    const [then, otherwise] = code.nestedIn(at + 1) as Iterable<number>;
    if (!code.isEmpty(then!) || otherwise === undefined) return;
    // Each operand is one instruction, so that nothing else is skipped with the call.
    if (!rowsBetween(start, at).every(isOperand)) return;
    // The entire group stays in the original code on a miss, including the locals written in its first assignments.
    const { receiver, scratch } = this;
    const count = this.keys.length;
    this.scratch = new Set(scratch);
    for (let row = code.start(otherwise); row < code.end(otherwise); ) {
      const next = this.assignment(row, code.end(otherwise));
      if (next === undefined) {
        this.keys.length = this.values.length = count;
        this.receiver = receiver;
        this.scratch = scratch;
        return;
      }
      row = next;
    }
    return at + 2;
  }

  /** `row` begins `local.get`, a type test and a branch: the branch for an ordinary object, which may follow one for proxies. */
  private ordinaryArm(row: number, end: number): number | undefined {
    const { code, calls, calleeOf } = this.facts;
    const [test, branch] = [row + 1, row + 2];
    if (branch >= end || !code.is(row, "local.get") || !code.is(branch, "if")) return;
    const [then, otherwise] = code.nestedIn(branch) as Iterable<number>;
    const tested = calleeOf(test);
    if (tested === undefined) return;
    if (tested === calls.isOrdinary) return then;
    if (tested !== calls.isProxy || otherwise === undefined) return;
    const [first, , , ...rest] = code.rowsOf(otherwise);
    if (first === undefined || !code.is(first, "local.get", code.word(row, 0))) return;
    if (calleeOf(first + 1) !== calls.isOrdinary || !rest.every((one) => code.isLocalAccess(one))) return;
    this.proxyTest = tested;
    return this.ordinaryArm(first, code.end(otherwise));
  }

  /** `receiver[key] = value`: type tests, the call of the writer or an error, and a result that nobody takes. */
  private assignment(start: number, end: number): number | undefined {
    const { code, calls, calleeOf, isKey } = this.facts;
    const [write, drop] = [start + 2, start + 3];
    const arm = this.ordinaryArm(start, end);
    if (arm === undefined || drop >= end || !code.is(drop, "drop")) return;
    const receiver = code.word(start, 0);
    if (receiver !== (this.receiver ?? receiver)) return;
    if (this.known.has(receiver) || this.scratch.has(receiver)) return;
    const rows = code.rowsOf(arm);
    const call = rows.findIndex((row) => calleeOf(row) === calls.write);
    if (call < 4 || !code.is(rows[0]!, "local.get", receiver)) return;
    const [literal] = this.atStart([rows[1]!]) ?? [];
    // The last operand is the place of the key.
    const value = this.atStart(rows.slice(2, call - 1));
    if (!value || literal === undefined || !code.is(literal, "global.get")) return;
    const key = code.word(literal, 0);
    if (!isKey(key) || !this.answersOnly(rows.slice(call + 1)) || this.keys.includes(key)) return;
    this.receiver = receiver;
    this.keys.push(key);
    this.values.push(value);
    // Nothing but the branch has code below it.
    for (const list of code.nestedIn(write))
      code.walk(list, (row) => {
        const local = writtenLocal(code, row);
        if (local === undefined) return;
        this.scratch.add(local);
      });
    return drop + 1;
  }

  /** What follows a successful write only makes the result of the expression. */
  private answersOnly([branch, ...rest]: readonly number[]): boolean {
    const { code } = this.facts;
    if (branch === undefined || !code.is(branch, "if")) return false;
    const [then] = code.nestedIn(branch) as Iterable<number>;
    return code.rowsOf(then!).length === 1 && rest.every((row) => code.isLocalAccess(row));
  }
}

/**
 * The first run in `list` that is worth a step of its own. A function that may collect when it ends has its body in a block
 * (`linear/collector.ts`), so a block counts as part of the list around it.
 */
function findRun(facts: RunFacts, list: number, around: readonly number[] = []): Run | undefined {
  const { code } = facts;
  const lists = [...around, list];
  const last = code.end(list);
  for (let start = code.start(list); start < last; start++) {
    if (code.is(start, "block")) {
      const inner = findRun(facts, code.nestedIn(start)[0]!, lists);
      if (inner) return mayRead(code, start + 1, last, inner.scratch) ? undefined : inner;
    }
    const run = new RunReader(facts);
    let end = start;
    while (end < last && run.keys.length < FULL) {
      const next = run.next(end, last);
      if (next === undefined) break;
      end = next;
    }
    if (run.receiver === undefined) continue;
    const { keys, values, receiver, definitions, proxyTest, scratch } = run;
    if (keys.length < MIN_WRITES || mayRead(code, end, last, scratch)) return;
    return { lists, start, end, receiver, keys, values, definitions, proxyTest, scratch };
  }
  return;
}

/** The run of each function that has one. */
export function assignmentRuns(
  mod: PackedStorage & { invocationContext?: InvocationContextSlots },
  d: WideLayout,
  calls: AssignmentCalls,
): readonly (Run | undefined)[] {
  if (calls.isOrdinary === undefined) return [];
  const isUndefined = undefinedRows(mod, calls.undefinedGlobal);
  const boolean = mod.invocationContext?.booleanDemand;
  const { code } = mod;
  const facts: RunFacts = {
    ...{ code, calls, calleeOf: calleeIn(mod) },
    isKey: (global) => literalPropertyKey(mod.globals[global] as GlobalDef<NeutralInstr>, d.hashedString),
    isOperand: (row) => OPERANDS.has(code.name(row)) || isUndefined(row),
    booleanBox: boolean && physicalFunctionIndex(mod, boolean.box),
  };
  return mod.functions.map(({ list }) => findRun(facts, list));
}

/** Tries the run of every function as one step. `fixed` has the slots of the fixed keys. */
export function fillRecords<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: WideLayout,
  runs: readonly (Run | undefined)[],
  fixed: ReadonlyMap<number, number>,
): Packed<M> {
  const { code } = mod;
  const fillers = new Map<string, { slots: (number | undefined)[]; integers: boolean[]; index: number }>();
  const slotsOf = (run: Run) => run.keys.map((key) => fixed.get(key));
  for (const run of runs) {
    if (!run) continue;
    const slots = slotsOf(run),
      key = slots.join();
    // A filler is shared by all constructors with this sequence. Intersect their proofs.
    const known = fillers.get(key);
    const integers = slots.map((slot, i) => {
      if (slot === undefined || !d.expected?.has(slot) || known?.integers[i] === false) return false;
      const rows = run.values[i]!;
      return rows.length === 2 && code.is(rows[0]!, "i32.const") && code.is(rows[1]!, "integer.box");
    });
    fillers.set(key, { slots, integers, index: known?.index ?? fillers.size });
  }
  if (!fillers.size) return mod;

  const firstType = indexPhysicalTypes(mod.types).entries.length;
  const firstFunction = mod.functions.length;
  const learner = fillers.size;
  const signatures = new Map<string, number>();
  const types = [...mod.types];
  const helpers = [...fillers.values()].map(({ slots, integers }) => {
    const key = integers.join();
    if (!signatures.has(key)) {
      signatures.set(key, firstType + signatures.size);
      types.push(fillerType(d, integers));
    }
    return wideFiller(d, signatures.get(key)!, slots, integers);
  });
  helpers.push(wideFillLearner(d, firstType + signatures.size));
  types.push(learnerType(d));
  const call = (helper: number): NeutralInstr => ({ op: "call", funcIdx: firstFunction + helper });
  const globals = [...mod.globals];
  const functions = mod.functions.map((fn, index) => {
    const run = runs[index];
    if (!run) return fn;
    const { lists, start, end, receiver, keys, values, definitions, proxyTest } = run;
    const fill = globalGet(globals.push(fillGlobal(d, keys)) - 1);
    const filler = fillers.get(slotsOf(run).join())!;
    // Match ref.i31 followed by i31.get_s, including truncated literal payloads.
    const args = values.flatMap((rows, i): CodeEntry[] =>
      filler.integers[i] ? [{ op: "i32.const", value: (code.word(rows[0]!, 0) << 1) >> 1 }] : [...rows],
    );
    const general = code.add([...rowsBetween(start, end), get(receiver), fill, call(learner)]);
    const fills: CodeEntry[] = [get(receiver), ...args, fill, call(filler.index)];
    const replaced: readonly CodeEntry[] = [
      ...(proxyTest === undefined
        ? fills
        : [
            get(receiver),
            { op: "call", funcIdx: proxyTest } as const,
            { of: i32If([], []), nested: [code.add([n(0)]), code.add(fills)] } satisfies CodeEntry,
          ]),
      { of: ifEmpty<NeutralInstr>([], []), nested: [code.add(definitions), general] },
    ];
    const list = withReplacedRows(
      code,
      fn.list,
      (one) => lists.includes(one),
      (row, out) => {
        if (row === start) out.push(...replaced);
        return start <= row && row < end;
      },
    );
    return { ...fn, list };
  });
  return {
    ...mod,
    types,
    globals,
    functions: [...functions, ...helpers.map((fn) => packFunction(code, fn))],
  };
}
