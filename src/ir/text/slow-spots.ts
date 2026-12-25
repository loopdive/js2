// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) The places of a program that decide at run time what the compiler could not prove, and why it could not. They
// are read off the final IR, so what an optimization removed is not listed.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { calledIntrinsic } from "../core/node-questions.js";
import {
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import { isLoop } from "../passes/inline-small.js";
import { type AnnotatedProgram, lineOwnership, sourceUnit } from "./source-units.js";

export interface SlowSpot {
  readonly line: number;
  readonly functionName: string;
  /** What happens at run time. */
  readonly work: string;
  /** Why the compiler could not avoid it, where the IR shows it. */
  readonly reason?: string;
  /** How often this work stands on the line. */
  readonly count: number;
  /** An estimate: 1, and ten times as much for each loop around it, also in the callers. */
  readonly runs: number;
}

/** How often a loop is taken to run its body. */
const PASSES = 10;
/** Keeps the estimate of a recursive function finite. */
const MOST_RUNS = 1e6;

const WORK: Readonly<Record<string, string>> = {
  "js.object.get": "looks up a property by name",
  "js.object.get-index": "looks up an element of an unknown object",
  "js.object.set": "stores a property by name",
  "js.object.set-index": "stores an element of an unknown object",
  __dynamic_add: "finds out whether + adds or joins text",
  "js.number.box": "puts a number in a box",
};

/** The work of an instruction that proven types would avoid. */
function workOf(instr: IrInstr): string | undefined {
  if (instr.kind.startsWith("dyn.")) return `runs ${instr.kind.slice(4)} on a value of unknown type`;
  const name = instr.kind === "intrinsic" ? instr.id : calledIntrinsic(instr);
  if (name === undefined) return undefined;
  return name.startsWith("js.closure.call") ? "calls a function that is not known" : WORK[name];
}

/** Where the values of a function come from and go to, in the words of its source. */
class ValueNames {
  private readonly definitions = new Map<IrValueId, IrInstr>();
  private readonly takers = new Map<IrValueId, string>();
  /** The result that a value of one arm becomes. */
  private readonly joins = new Map<IrValueId, IrValueId>();
  private readonly params: ReadonlyMap<IrValueId, string>;

  constructor(
    private readonly fn: IrFunction,
    /** Whether a call goes to a function of the source. */
    private readonly isOwn: (call: IrInstrCall) => boolean,
  ) {
    this.params = new Map(fn.params.map(({ value, name }) => [value, name]));
    for (const { instrs, terminator } of fn.blocks) {
      for (const root of instrs) forEachInstrDeep(root, (instr) => this.enter(instr));
      if (terminator.kind === "return")
        for (const value of terminator.values) this.takers.set(value, `\`${fn.name}\` returns any value`);
    }
  }

  private enter(instr: IrInstr): void {
    if (instr.result !== null) this.definitions.set(instr.result, instr);
    if (instr.kind === "if" && instr.result !== null)
      for (const value of [instr.thenValue, instr.elseValue]) this.joins.set(value, instr.result);
    if (instr.kind === "slot.write") this.takers.set(instr.value, `\`${this.slot(instr.slotIndex)}\` holds any value`);
    if (instr.kind === "global.set") this.takers.set(instr.value, `\`${instr.target.name}\` holds any value`);
    if (instr.kind === "call") for (const arg of instr.args) this.takers.set(arg, this.callee(instr));
  }

  private callee(call: IrInstrCall): string {
    const work = workOf(call);
    if (work !== undefined) return `the code that takes it ${work}`;
    return this.isOwn(call) ? `\`${call.target.name}\` takes any value` : "a helper of the compiler takes any value";
  }

  private slot(index: number): string {
    return this.fn.slots![index]!.name;
  }

  /** Why the compiler could not avoid the work of `instr`: what it works on or, for a box, what takes it. */
  reason(instr: IrInstr): string | undefined {
    if (instr.kind === "intrinsic") return this.taker(instr.result!);
    for (const operand of directUses(instr)) {
      const origin = this.origin(operand);
      if (origin !== undefined) return origin;
    }
    return undefined;
  }

  private taker(value: IrValueId): string | undefined {
    const joined = this.joins.get(value);
    return this.takers.get(value) ?? (joined === undefined ? undefined : this.taker(joined));
  }

  private origin(value: IrValueId): string | undefined {
    const param = this.params.get(value);
    if (param !== undefined) return `the type of the parameter \`${param}\` is not proven`;
    const definition = this.definitions.get(value);
    switch (definition?.kind) {
      case "coerce.to_externref":
        return this.origin(definition.value);
      case "if":
        return this.origin(definition.thenValue) ?? this.origin(definition.elseValue);
      case "slot.read":
        return `the type of \`${this.slot(definition.slotIndex)}\` is not proven`;
      case "loop.param":
        return `the type of \`${definition.name}\` is not proven`;
      case "global.get":
        return `the type of \`${definition.target.name}\` is not proven`;
      case "call":
        return workOf(definition) ? "it works on the result of another such place" : undefined;
      default:
        return undefined;
    }
  }
}

/** One place that does such work, `depth` loops deep in its function. */
interface Site {
  readonly instr: IrInstr;
  readonly work: string;
  readonly line: number;
  readonly depth: number;
}

interface FunctionSites {
  readonly fn: IrFunction;
  /** Undefined for a support function the compiler adds, which has no line in the source. */
  readonly sites?: readonly Site[];
  readonly calls: readonly { readonly callee: IrUnitId; readonly depth: number }[];
}

function functionSites(program: AnnotatedProgram, source: string): FunctionSites[] {
  const owns = lineOwnership(program, source);
  return program.ir.functions.map((fn) => {
    const unit = sourceUnit(program, fn.unitId);
    const sites: Site[] = [];
    const calls: { callee: IrUnitId; depth: number }[] = [];
    // Inlined code counts for the line that it was inlined into, as in `annotateProgramIr`.
    let line = unit?.line ?? 0;
    let isWritten = unit?.id === fn.unitId;
    const visit = (instr: IrInstr, depth: number): void => {
      const written = instr.site?.line;
      if (unit && written !== undefined && owns(unit, written)) {
        line = written;
        isWritten = true;
      }
      if (instr.kind === "call" && instr.target.binding.kind === "unit")
        calls.push({ callee: instr.target.binding.unitId, depth });
      const work = workOf(instr);
      if (work !== undefined) sites.push({ instr, work, line, depth });
      const inner = depth + (isLoop(instr) ? 1 : 0);
      forEachNestedBuffer(instr, (body) => body.forEach((nested) => visit(nested, inner)));
    };
    for (const block of fn.blocks) for (const instr of block.instrs) visit(instr, 0);
    return { fn, calls, sites: isWritten ? sites : undefined };
  });
}

const runsAt = (functionRuns: number, depth: number): number => Math.min(MOST_RUNS, functionRuns * PASSES ** depth);

/** A function is taken to run as often as the busiest place that calls it. */
function estimatedRuns(functions: readonly FunctionSites[]): ReadonlyMap<IrUnitId, number> {
  const runs = new Map(functions.map(({ fn }) => [fn.unitId, 1]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const { fn, calls } of functions) {
      for (const { callee, depth } of calls) {
        const wanted = runsAt(runs.get(fn.unitId)!, depth);
        if (wanted <= (runs.get(callee) ?? MOST_RUNS)) continue;
        runs.set(callee, wanted);
        changed = true;
      }
    }
  }
  return runs;
}

/** The slow spots of the program's own functions, the most costly first. */
export function slowSpots(program: AnnotatedProgram, source: string): SlowSpot[] {
  const functions = functionSites(program, source);
  const runs = estimatedRuns(functions);
  const own = new Set(functions.filter(({ sites }) => sites).map(({ fn }) => fn.unitId));
  const isOwn = ({ target: { binding } }: IrInstrCall): boolean => binding.kind === "unit" && own.has(binding.unitId);
  const spots = new Map<string, SlowSpot>();
  for (const { fn, sites = [] } of functions) {
    const names = new ValueNames(fn, isOwn);
    for (const { instr, work, line, depth } of sites) {
      const spot = {
        line,
        functionName: fn.name,
        work,
        reason: names.reason(instr),
        runs: runsAt(runs.get(fn.unitId)!, depth),
      };
      const key = JSON.stringify([fn.unitId, spot]);
      spots.set(key, { ...spot, count: (spots.get(key)?.count ?? 0) + 1 });
    }
  }
  return [...spots.values()].sort((a, b) => b.runs * b.count - a.runs * a.count || a.line - b.line);
}

export function formatSlowSpots(fileName: string, spots: readonly SlowSpot[]): string {
  if (spots.length === 0) return `${fileName}: nothing is decided at run time\n`;
  const rows = spots.map(({ line, functionName, work, reason, count, runs }) => {
    const times = count > 1 ? ` (${count} times)` : "";
    const because = reason ? `, because ${reason}` : "";
    return `${String(runs).padStart(9)}  ${fileName}:${line} in ${functionName}: ${work}${times}${because}`;
  });
  return `${["     runs  what is decided at run time", ...rows].join("\n")}\n`;
}
