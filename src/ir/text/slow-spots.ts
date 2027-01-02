// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) The places of a program that decide at run time what the compiler could not prove, and why it could not. They
// are read off the final IR, so what an optimization removed is not listed.

import { listUnder } from "../../shared/contracts/list-under.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { isLoop } from "../core/node-questions.js";
import {
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrSiteId,
  type IrValueId,
} from "../core/nodes.js";
import { type CallPlace, estimatedRuns, runsAt } from "./estimated-runs.js";
import { constantTexts, ValueNames } from "./slow-causes.js";
import { type Work, workOf } from "./slow-work.js";
import { type AnnotatedProgram, programFunctions, type SourceTexts, SourceUnits } from "./source-units.js";

export interface SlowSpot {
  readonly line: number;
  readonly column: number;
  /** What happens at run time. */
  readonly work: string;
  /** Why the compiler could not avoid it, where the IR shows it. */
  readonly reason?: string;
  /** What has no proven type, where proving that would avoid the work. */
  readonly unproven?: string;
  /** What to write instead, where that is known to avoid the work. */
  readonly fix?: string;
  /** How often this work stands on the line. */
  readonly count: number;
  /** An estimate of the busiest: 1, and ten times as much for each loop around it, also in the callers. */
  readonly runs: number;
  /** All of it together, in the unit of `Work.cost`. */
  readonly cost: number;
  /** The operations of the source that it is a part of, where the IR names them. */
  readonly operations: readonly SlowOperation[];
}

/** What one operation of the source costs, by the place that the trace of the lowering gave it. */
export interface SlowOperation {
  readonly site: IrSiteId;
  /** The property that it looks up by name. */
  readonly property?: string;
  readonly cost: number;
}

/** A function of the source, with what it decides at run time, the most costly first. */
export interface SourceFunction {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly name: string;
  /** The functions of the IR that it became. */
  readonly parts: readonly Pick<IrFunction, "unitId" | "name">[];
  readonly spots: readonly SlowSpot[];
}

/** One place that does such work, `depth` loops deep in its function. */
interface Site {
  readonly instr: IrInstr;
  readonly work: Work;
  readonly at: Pick<SlowSpot, "line" | "column">;
  readonly depth: number;
  readonly property?: string;
}

interface FunctionSites {
  readonly fn: IrFunction;
  /** The function of the source that `fn` is, or that its code comes from. */
  readonly unit?: IrUnitRecord;
  /** Undefined for a support function the compiler adds, which has no line in the source. */
  readonly sites?: readonly Site[];
  readonly texts: ReadonlyMap<IrValueId, string>;
  readonly calls: readonly CallPlace<IrUnitId>[];
  /** The properties that it reads: a function of the program with that name is taken to be called there. */
  readonly reads: readonly CallPlace<string>[];
}

function functionSites(program: AnnotatedProgram, units: SourceUnits): FunctionSites[] {
  const own = programFunctions(program);
  return program.ir.functions.map((fn) => {
    const unit = units.homeOf(fn);
    const sites: Site[] = [];
    const calls: CallPlace<IrUnitId>[] = [];
    const reads: CallPlace<string>[] = [];
    const texts = constantTexts(fn);
    // Inlined code counts for the line that it was inlined into, as in `annotateProgramIr`.
    let at = { line: unit?.line ?? 0, column: unit?.column ?? 0 };
    let isWritten = unit?.id === units.originalOf(fn.unitId);
    const visit = (instr: IrInstr, depth: number): void => {
      if (unit && instr.site?.line !== undefined && units.owns(unit, instr.site)) {
        at = { line: instr.site.line, column: (instr.site.column ?? 0) + 1 };
        isWritten = true;
      }
      const target = instr.kind === "closure.new" ? instr.liftedFunc : instr.kind === "call" ? instr.target : undefined;
      const callee = target?.binding.kind === "unit" ? target.binding.unitId : undefined;
      if (callee) calls.push({ callee, depth });
      // A function of the source can have the name of a helper.
      const work = callee && own.has(callee) ? undefined : workOf(instr);
      const property = work?.reads === "property" ? texts.get(directUses(instr)[1]!) : undefined;
      if (property !== undefined) reads.push({ callee: property, depth });
      if (work !== undefined) sites.push({ instr, work, at, depth, property });
      const inner = depth + (isLoop(instr) ? 1 : 0);
      forEachNestedBuffer(instr, (body) => body.forEach((nested) => visit(nested, inner)));
    };
    for (const block of fn.blocks) for (const instr of block.instrs) visit(instr, 0);
    return {
      fn,
      unit,
      texts,
      calls,
      reads,
      sites: isWritten ? sites : undefined,
    };
  });
}

/** The calls of each function, also those that only the name of the property tells. */
function callPlaces(functions: readonly FunctionSites[], units: SourceUnits): Map<IrUnitId, CallPlace<IrUnitId>[]> {
  const byName = new Map<string, IrUnitId[]>();
  for (const { fn, unit } of functions) {
    if (!unit || unit.kind === "module-init") continue;
    const name = units.nameOf(unit).split(".").at(-1)!;
    listUnder(byName, name, fn.unitId);
  }
  return new Map(
    functions.map(({ fn, calls, reads }) => {
      const named = reads.flatMap(({ callee, depth }) =>
        (byName.get(callee) ?? []).map((id) => ({ callee: id, depth })),
      );
      return [fn.unitId, [...calls, ...named]];
    }),
  );
}

/** The functions in the source files `texts`. */
export function sourceFunctions(program: AnnotatedProgram, texts: SourceTexts): SourceFunction[] {
  const units = new SourceUnits(program, texts);
  const functions = functionSites(program, units);
  const runs = estimatedRuns(callPlaces(functions, units));
  const names = new Map(program.ir.functions.map(({ unitId, name }) => [unitId, name]));
  const written = functions.filter(({ sites }) => sites);
  const own = new Map(written.map(({ fn }) => [fn.unitId, names.get(units.originalOf(fn.unitId)) ?? fn.name]));
  const ownName = ({ target: { binding } }: IrInstrCall) =>
    binding.kind === "unit" ? own.get(binding.unitId) : undefined;
  const found = new Map<IrUnitRecord, { parts: Pick<IrFunction, "unitId" | "name">[]; spots: Map<string, SlowSpot> }>();
  for (const { fn, unit, texts, sites } of functions) {
    if (!unit || !sites) continue;
    const row = found.get(unit) ?? { parts: [], spots: new Map<string, SlowSpot>() };
    found.set(unit, row);
    row.parts.push({ unitId: fn.unitId, name: fn.name });
    const original = { ...fn, name: own.get(fn.unitId)! };
    const values = new ValueNames(original, texts, ownName, units.originalOf(fn.unitId) === unit.id);
    for (const { instr, work, at, depth, property } of sites) {
      const cause = values.cause(instr, work, depth > 0);
      const key = [at.line, work.text, cause?.reason, cause?.fix].join("|");
      const before = row.spots.get(key) ?? {
        ...at,
        work: work.text,
        ...cause,
        count: 0,
        runs: 0,
        cost: 0,
        operations: [],
      };
      const often = runsAt(runs.get(fn.unitId)!, depth);
      const cost = often * work.cost;
      row.spots.set(key, {
        ...before,
        count: before.count + 1,
        runs: Math.max(before.runs, often),
        cost: before.cost + cost,
        operations: instr.site ? [...before.operations, { site: instr.site, property, cost }] : before.operations,
      });
    }
  }
  return [...found].map(([unit, { parts, spots }]) => ({
    file: units.fileOf(unit),
    line: unit.line,
    column: unit.column,
    name: units.nameOf(unit),
    parts,
    spots: [...spots.values()].sort((a, b) => b.cost - a.cost || a.line - b.line),
  }));
}
