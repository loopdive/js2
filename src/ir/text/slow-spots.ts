// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) The places of a program that decide at run time what the compiler could not prove, and why it could not. They
// are read off the final IR, so what an optimization removed is not listed.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { IR_CLOSURE_METHOD_PREFIX } from "../core/closure-invocation-callables.js";
import { isLoop } from "../core/node-questions.js";
import {
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import { type AnnotatedProgram, lineOwnership, sourceUnit } from "./source-units.js";

export interface SlowSpot {
  readonly line: number;
  readonly functionName: string;
  /** What happens at run time. */
  readonly work: string;
  /** Why the compiler could not avoid it, where the IR shows it. */
  readonly reason?: string;
  /** What to write instead, where that is known to avoid the work. */
  readonly fix?: string;
  /** How often this work stands on the line. */
  readonly count: number;
  /** An estimate: 1, and ten times as much for each loop around it, also in the callers. */
  readonly runs: number;
}

/** How often a loop is taken to run its body. */
const PASSES = 10;
/** Keeps the estimate of a recursive function finite. */
const MOST_RUNS = 1e6;

interface Work {
  readonly text: string;
  /** The operands whose unproven types cause it. For none, it is a box, which whoever takes it causes. */
  readonly causes: readonly number[];
  /** (#9355) What to write instead, where `params`, parameters that the function never changes, cause it. */
  readonly fix?: (params: readonly string[], isInLoop: boolean) => string | undefined;
}

/** What the compiler shows of the cause of some work. */
interface Cause {
  readonly reason: string;
  readonly fix?: string;
}

/** Where a value comes from. */
interface Origin {
  readonly reason: string;
  /** The parameter that it is. */
  readonly param?: string;
}

const convert = (params: readonly string[]): string => {
  const [names, calls] = [params.map((name) => `\`${name}\``), params.map((name) => `Number(${name})`)];
  return `if ${names.join(" and ")} can only be a number, use ${calls.join(" and ")}`;
};
const readOnce = ([name]: readonly string[], isInLoop: boolean): string | undefined =>
  isInLoop ? `if the loop does not change this property of \`${name}\`, read it once before the loop` : undefined;
const callByName = ([name]: readonly string[]): string =>
  `if \`${name}\` is always the same function, call that by its own name`;

const COMPARES: Work = { text: "compares values of unknown type", causes: [0, 1] };
/** By the name of the called function or intrinsic. A name that ends in `*` stands for all that begin so. */
const WORK: Readonly<Record<string, Work>> = {
  "js.object.get": { text: "looks up a property by name", causes: [0], fix: readOnce },
  "js.object.get-index": { text: "looks up an element of an unknown object", causes: [0] },
  "js.object.set": { text: "stores a property by name", causes: [0] },
  "js.object.set-index": { text: "stores an element of an unknown object", causes: [0] },
  "js.object.has": { text: "searches a property by name", causes: [0] },
  "js.object.has-index": { text: "searches an element of an unknown object", causes: [0] },
  "js.object.delete": { text: "deletes a property by name", causes: [0] },
  "js.object.delete-index": { text: "deletes an element of an unknown object", causes: [0] },
  "js.object.for-in-keys": { text: "lists the property names of an unknown object", causes: [0] },
  "js.value.strict_eq": COMPARES,
  "js.number.box": { text: "puts a number in a box", causes: [] },
  [`${IR_CLOSURE_METHOD_PREFIX}*`]: { text: "calls a function that is not known", causes: [1], fix: callByName },
  "__member_get*": { text: "looks up a key of unknown type", causes: [0, 1] },
  "__member_set*": { text: "stores under a key of unknown type", causes: [0, 1] },
  "__construct*": { text: "constructs with a function that is not known", causes: [0] },
  __iterable_list: { text: "iterates over an unknown object", causes: [0] },
  __dynamic_add: { text: "finds out whether + adds or joins text", causes: [0, 1], fix: convert },
  "__numeric_*": { text: "calculates with values of unknown type", causes: [0, 1], fix: convert },
  "__compare_*": { ...COMPARES, fix: convert },
  __loose_equals: COMPARES,
  __to_number_slow: { text: "tests whether a value is a number", causes: [0] },
  "__to_primitive_*": { text: "turns an unknown value into a number or text", causes: [0] },
};
const WORK_BY_PREFIX = Object.entries(WORK)
  .filter(([name]) => name.endsWith("*"))
  .map(([name, work]) => [name.slice(0, -1), work] as const);

/** The work of an instruction that proven types would avoid. */
function workOf(instr: IrInstr): Work | undefined {
  if (instr.kind !== "call" && instr.kind !== "intrinsic") return undefined;
  const name = instr.kind === "call" ? instr.target.name : instr.id;
  return WORK[name] ?? WORK_BY_PREFIX.find(([prefix]) => name.startsWith(prefix))?.[1];
}

/** Whether a variable has its name from the source, not from the compiler. */
const isSourceName = (name: string): boolean => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name);

const unproven = (name: string): Origin | undefined =>
  isSourceName(name) ? { reason: `the type of \`${name}\` is not proven` } : undefined;

/** Where the values of a function come from and go to, in the words of its source. */
class ValueNames {
  private readonly definitions = new Map<IrValueId, IrInstr>();
  private readonly takers = new Map<IrValueId, Cause>();
  /** The result that a value of one arm becomes. */
  private readonly joins = new Map<IrValueId, IrValueId>();
  private readonly params: ReadonlyMap<IrValueId, string>;

  constructor(
    private readonly fn: IrFunction,
    /** Whether a call goes to a function of the source. */
    private readonly isOwn: (call: IrInstrCall) => boolean,
    /** A function split off another one has parameters that the source does not know. */
    hasSourceParams: boolean,
  ) {
    this.params = new Map(hasSourceParams ? fn.params.map(({ value, name }) => [value, name]) : []);
    const returned: Cause = {
      reason: "the function returns any value",
      fix: hasSourceParams && !fn.exported ? "return a number on every path through the function" : undefined,
    };
    for (const { instrs, terminator } of fn.blocks) {
      for (const root of instrs) forEachInstrDeep(root, (instr) => this.enter(instr));
      if (terminator.kind === "return") for (const value of terminator.values) this.takers.set(value, returned);
    }
  }

  private enter(instr: IrInstr): void {
    if (instr.result !== null) this.definitions.set(instr.result, instr);
    if (instr.kind === "if" && instr.result !== null)
      for (const value of [instr.thenValue, instr.elseValue]) this.joins.set(value, instr.result);
    if (instr.kind === "slot.write") this.holds(instr.value, this.slot(instr.slotIndex), true);
    if (instr.kind === "global.set") this.holds(instr.value, instr.target.name, false);
    if (instr.kind === "call") for (const arg of instr.args) this.takers.set(arg, this.callee(instr));
  }

  private holds(value: IrValueId, name: string, isLocal: boolean): void {
    if (!isSourceName(name)) return;
    // The caller chooses the first value of a parameter.
    const isParam = this.fn.params.some((param) => param.name === name);
    this.takers.set(value, {
      reason: `\`${name}\` holds any value`,
      fix: isLocal && !isParam ? `keep \`${name}\` for numbers only, from its first value on` : undefined,
    });
  }

  private callee(call: IrInstrCall): Cause {
    const work = workOf(call);
    if (work !== undefined) return { reason: `the code that takes it ${work.text}` };
    return { reason: `${this.isOwn(call) ? `\`${call.target.name}\`` : "a helper of the compiler"} takes any value` };
  }

  private slot(index: number): string {
    return this.fn.slots![index]!.name;
  }

  /** Why the compiler could not avoid the work of `instr`: what it works on or, for a box, what takes it. */
  cause(instr: IrInstr, { causes, fix }: Work, isInLoop: boolean): Cause | undefined {
    if (causes.length === 0) return this.taker(instr.result!);
    const operands = directUses(instr);
    const origins = causes.map((index) => this.origin(operands[index]!)).filter((origin) => origin !== undefined);
    if (origins.length === 0) return undefined;
    const params = new Set(origins.map(({ param }) => param).filter((param) => param !== undefined));
    return { reason: origins[0]!.reason, fix: params.size > 0 ? fix?.([...params], isInLoop) : undefined };
  }

  private taker(value: IrValueId): Cause | undefined {
    const joined = this.joins.get(value);
    return this.takers.get(value) ?? (joined === undefined ? undefined : this.taker(joined));
  }

  private origin(value: IrValueId): Origin | undefined {
    const param = this.params.get(value);
    if (param !== undefined) return { param, reason: `the type of the parameter \`${param}\` is not proven` };
    const definition = this.definitions.get(value);
    switch (definition?.kind) {
      case "coerce.to_externref":
        return this.origin(definition.value);
      case "if":
        return this.origin(definition.thenValue) ?? this.origin(definition.elseValue);
      case "slot.read":
        return unproven(this.slot(definition.slotIndex));
      case "loop.param":
        return unproven(definition.name);
      case "global.get":
        return unproven(definition.target.name);
      case "call":
        return workOf(definition) ? { reason: "it works on the result of another such place" } : undefined;
      default:
        return undefined;
    }
  }
}

/** One place that does such work, `depth` loops deep in its function. */
interface Site {
  readonly instr: IrInstr;
  readonly work: Work;
  readonly line: number;
  readonly depth: number;
}

interface FunctionSites {
  readonly fn: IrFunction;
  /** The function of the source that `fn` is or was split off. */
  readonly unit?: IrUnitRecord;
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
    return { fn, unit, calls, sites: isWritten ? sites : undefined };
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
  for (const { fn, unit, sites } of functions) {
    if (!unit || !sites) continue;
    const names = new ValueNames(fn, isOwn, fn.unitId === unit.id);
    for (const { instr, work, line, depth } of sites) {
      const spot = {
        line,
        functionName: unit.displayName,
        work: work.text,
        ...names.cause(instr, work, depth > 0),
        runs: runsAt(runs.get(fn.unitId)!, depth),
      };
      const key = JSON.stringify([unit.id, spot]);
      spots.set(key, { ...spot, count: (spots.get(key)?.count ?? 0) + 1 });
    }
  }
  return [...spots.values()].sort((a, b) => b.runs * b.count - a.runs * a.count || a.line - b.line);
}

export function formatSlowSpots(fileName: string, spots: readonly SlowSpot[]): string {
  if (spots.length === 0) return `${fileName}: nothing is decided at run time\n`;
  const rows = spots.map(({ line, functionName, work, reason, fix, count, runs }) => {
    const times = count > 1 ? ` (${count} times)` : "";
    const because = reason ? `, because ${reason}` : "";
    const row = `${String(runs).padStart(9)}  ${fileName}:${line} in ${functionName}: ${work}${times}${because}`;
    return fix ? `${row}\n${" ".repeat(11)}fix: ${fix}` : row;
  });
  return `${["     runs  what is decided at run time", ...rows].join("\n")}\n`;
}
