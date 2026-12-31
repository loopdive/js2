// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10696) Copies functions into their callers where that spares an object: one that a function makes and another reads,
 * like the vectors of `a.subtract(b).dot(c)`. `inline-small.ts` asks whether a function is small enough to copy. A copy
 * here may be larger, because the object costs more than the code.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { directCallGraph, ofCallee } from "../analysis/known-callers.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import type { IrUnitId } from "../identity.js";
import { Kind } from "../packed/codes.js";
import { readingOf } from "../packed/reading.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { cleanUp } from "./clean-up.js";
import { failingInACall } from "./failing-code.js";
import { foldInstanceTests, type KnownParameters } from "./fold-instance-tests.js";
import {
  applyCopies,
  canCopy,
  type InlineBody,
  inlineBody,
  Place,
  placesIn,
  type PlannedCopy,
} from "./inline-small.js";
import { InstanceVersions } from "./instance-versions.js";
import { type BodyOf, copiesThatSpareObjects, objectsOf } from "./object-copies.js";
import { scalarizeInstances } from "./scalar-instances.js";

/** The operations of a function that is copied. */
const MAX_OPERATIONS = 110;
/** The operations that all copies add to a function. */
const MAX_GROWTH = 2000;

/** `functions` with such copies; the same reference if there are none. */
export function spareObjects(functions: readonly IrFunction[], registry?: AllocSiteRegistry): readonly IrFunction[] {
  const callSites = new Map<IrUnitId, number>();
  const graph = directCallGraph(
    functions,
    (id) => `spareObjects: duplicate IR function unit '${id}'`,
    (_, _call, { unitId }) => callSites.set(unitId, (callSites.get(unitId) ?? 0) + 1),
  );
  const current = new Map(graph.byUnitId);
  const copier = new ObjectSparingCopier(current, callSites, graph.recursiveSet);
  const replaced: IrInstrCall[] = [];
  // Callees come first, so that a copy has no object left that its own copies spare.
  for (const unitId of graph.calleesFirst.flat()) {
    const fn = current.get(unitId)!;
    if (suspendsFunction(fn) || hasCountedStringAppend(fn)) continue;
    current.set(unitId, copier.into(fn, replaced, registry));
  }
  // Only now: a function whose call a copy replaced can be copied with that call, and the copy forks its site.
  for (const call of replaced) retireAllocsIn(call, registry);
  const made = functions.map(({ unitId }) => current.get(unitId)!);
  return made.every((fn, index) => fn === functions[index]) ? functions : made;
}

class ObjectSparingCopier {
  readonly #bodies = new Map<IrFunction, InlineBody | undefined>();
  readonly #versions = new InstanceVersions((version, known) => this.into(version, [], undefined, known));

  constructor(
    private readonly functions: ReadonlyMap<IrUnitId, IrFunction>,
    private readonly callSites: ReadonlyMap<IrUnitId, number>,
    private readonly recursive: ReadonlySet<IrUnitId>,
  ) {}

  /** `fn` with copies in the place of the calls that they spare an object. Adds the calls to `replaced`. */
  into(
    fn: IrFunction,
    replaced: IrInstrCall[],
    registry?: AllocSiteRegistry,
    parameters?: KnownParameters,
  ): IrFunction {
    const objects = objectsOf(fn, this.#bodyOf, parameters);
    const folded = foldInstanceTests(fn, objects);
    const caller = folded === fn ? fn : cleanUp(folded, { registry, decidedBranches: "take-arm" });
    const copies = placedCopies(caller, copiesThatSpareObjects(caller, objects, this.#bodyOf));
    return copies.size === 0 ? caller : withoutSparedObjects(applyCopies(caller, copies, replaced, registry), registry);
  }

  readonly #bodyOf: BodyOf = (call, classOf) => {
    const callee = ofCallee(this.functions, call);
    if (!callee || this.recursive.has(callee.unitId) || hasCountedStringAppend(callee)) return undefined;
    if (call.args.length !== callee.params.length) return undefined;
    return this.#bodyFor((classOf && this.#versions.of(call, callee, classOf)) ?? callee);
  };

  #bodyFor(callee: IrFunction): InlineBody | undefined {
    if (!this.#bodies.has(callee)) {
      const calls = this.callSites.get(callee.unitId) ?? 1;
      this.#bodies.set(callee, inlineBody(callee, calls, MAX_OPERATIONS, true, failingInACall));
    }
    return this.#bodies.get(callee);
  }
}

/** The `chosen` copies by the rows of their calls, where each can stand and as long as the function does not grow too much. */
function placedCopies(caller: IrFunction, chosen: ReadonlyMap<IrInstr, InlineBody>): ReadonlyMap<number, PlannedCopy> {
  const copies = new Map<number, PlannedCopy>();
  if (chosen.size === 0) return copies;
  const packed = readingOf(caller);
  const places = placesIn(packed);
  let growth = 0;
  for (const row of packed.inOrder()) {
    if (packed.operationOf(row) !== Kind.call) continue;
    const original = packed.sources[row] as IrInstrCall;
    const body = chosen.get(original);
    if (!body || places[row]! & Place.throws || !canCopy(body.fn, (places[row]! & Place.repeated) !== 0)) continue;
    growth += body.operations;
    if (growth > MAX_GROWTH) break;
    copies.set(row, { original, body, args: original.args, site: original.site, fold: undefined });
  }
  return copies;
}

/** An object that goes can be the last that kept another one. */
function withoutSparedObjects(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const scalar = scalarizeInstances(fn, registry);
  const clean = cleanUp(scalar, { registry, decidedBranches: "take-arm" });
  return scalar === fn ? clean : withoutSparedObjects(clean, registry);
}
