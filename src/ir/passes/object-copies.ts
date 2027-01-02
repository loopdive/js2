// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10696) Which calls of a function have to become copies for an object to go. An object goes if each use of it reads or
 * writes a field, is in code that fails, or hands it to a function that does no more than that with it.
 */
import { functionContents } from "../analysis/function-contents.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isView } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall, IrTerminatorReturn, IrValueId } from "../core/nodes.js";
import type { IrClassShape } from "../core/types.js";
import { Kind } from "../packed/codes.js";
import { readingOf } from "../packed/reading.js";
import { failingCode } from "./failing-code.js";
import { type KnownClass, knownClassOf, type KnownParameters } from "./fold-instance-tests.js";
import { canCopy, type InlineBody, Place, placesIn, type PlannedCopy } from "./inline-small.js";
import { objectVariables } from "./object-variables.js";
import { isAnswered, isPlainCreation, usesOfInstance } from "./instance-uses.js";

/** The operations that all copies add to a function. */
const MAX_GROWTH = 2000;

/** What could take the place of a call, for arguments of the classes that `classOf` knows. */
export type BodyOf = (
  call: IrInstrCall,
  classOf?: (value: IrValueId) => KnownClass | undefined,
) => InlineBody | undefined;

/** The objects that `caller` gets from calls of functions that make them, and those that `parameters` hold. */
export function objectsOf(caller: IrFunction, bodyOf: BodyOf, parameters?: KnownParameters): KnownParameters {
  const objects = new Map(parameters);
  for (const call of functionContents(caller).ofKind("call")) {
    const body = call.result === null ? undefined : bodyOf(call);
    const shape = body && answeredShape(body);
    if (shape) objects.set(call.result!, { shape, exact: true, isPresent: true });
  }
  return objects;
}

/** The class of the object that `body` makes and answers, if nothing else keeps it. */
function answeredShape({ fn }: InlineBody): IrClassShape | undefined {
  const definitions = definitionsOf(fn);
  const [answer] = (fn.blocks[0]!.terminator as IrTerminatorReturn).values;
  let made = answer === undefined ? undefined : definitions.get(answer);
  while (isView(made)) made = definitions.get(made.value);
  if (made?.kind !== "class.new" || !isPlainCreation(made, fn)) return undefined;
  return usesOfInstance(made.result!, made.shape, fn).others.length > 0 ? undefined : made.shape;
}

/** The copies for the `objects` of `caller` and those that it makes itself, by the rows of the calls. */
export function copiesThatSpareObjects(
  caller: IrFunction,
  objects: KnownParameters,
  bodyOf: BodyOf,
): ReadonlyMap<number, PlannedCopy> {
  const definitions = definitionsOf(caller);
  const shapes = new Map<IrValueId, IrClassShape>();
  for (const [value, { shape, exact }] of objects) if (exact) shapes.set(value, shape);
  for (const made of functionContents(caller).ofKind("class.new"))
    if (isPlainCreation(made, caller)) shapes.set(made.result!, made.shape);
  const plan = new CopyPlan(caller, objects, bodyOf);
  if (shapes.size === 0) return plan.copies;

  const inVariables = new Set<IrValueId>();
  for (const { shape, holders, others, objects } of objectVariables(caller, (value) => shapes.get(value))) {
    if (!plan.add({ shape, holders, others, makers: objects.map((object) => definitions.get(object)) }, true)) continue;
    for (const object of objects) inVariables.add(object);
  }
  for (const [value, shape] of shapes) {
    if (inVariables.has(value)) continue;
    const { holders, others } = usesOfInstance(value, shape, caller);
    const made = definitions.get(value);
    // The caller of this function can go without an object that is answered, once its constructor's body is here.
    if (isAnswered(holders, caller) && (others.length === 0 || made?.kind !== "class.new")) continue;
    plan.add({ shape, holders, others, makers: [made] }, false);
  }
  return plan.copies;
}

/** What has to become copies for objects of `shape` to go. */
interface SparedObjects {
  readonly shape: IrClassShape;
  readonly holders: ReadonlySet<IrValueId>;
  readonly others: readonly IrInstr[];
  readonly makers: readonly (IrInstr | undefined)[];
}

class CopyPlan {
  readonly copies = new Map<number, PlannedCopy>();
  readonly #failing: ReadonlySet<IrInstr>;
  readonly #calls: ReadonlyMap<IrInstr, { readonly row: number; readonly place: number }>;
  readonly #bodies = new Map<IrInstr, InlineBody | undefined>();
  #growth = 0;

  constructor(
    private readonly caller: IrFunction,
    private readonly objects: KnownParameters,
    private readonly bodyOf: BodyOf,
  ) {
    this.#failing = failingCode(caller);
    this.#calls = callsIn(caller);
  }

  /** Copies all calls that keep the objects from going, or none. Those `inVariable` go only if they are no more than read. */
  add({ shape, holders, others, makers }: SparedObjects, inVariable: boolean): boolean {
    const calls = [
      ...makers.filter((made) => made?.kind === "call"),
      ...others.filter((use) => inVariable || !this.#failing.has(use)),
    ];
    const copies = new Map<number, PlannedCopy>();
    let growth = this.#growth;
    for (const original of calls) {
      if (original?.kind !== "call") return false;
      const body = this.#bodyFor(original);
      if (
        !body ||
        !original.args.every((arg, at) => !holders.has(arg) || usesOnlyFields(body.fn, at, shape, inVariable))
      )
        return false;
      const { row } = this.#calls.get(original)!;
      if (this.copies.has(row) || copies.has(row)) continue;
      growth += body.operations + body.rareSize;
      copies.set(row, { original, body, args: original.args, site: original.site, fold: undefined });
    }
    if (growth > MAX_GROWTH) return false;
    this.#growth = growth;
    for (const [row, copy] of copies) this.copies.set(row, copy);
    return true;
  }

  /** What can take the place of the call where it stands. */
  #bodyFor(call: IrInstrCall): InlineBody | undefined {
    if (!this.#bodies.has(call)) this.#bodies.set(call, this.#placeableBody(call));
    return this.#bodies.get(call);
  }

  #placeableBody(call: IrInstrCall): InlineBody | undefined {
    const { place } = this.#calls.get(call)!;
    if (place & Place.throws) return undefined;
    const { caller, objects } = this;
    const body = this.bodyOf(call, (value) =>
      knownClassOf(value, definitionsOf(caller), irValueTypes(caller), objects),
    );
    return body && canCopy(body.fn, (place & Place.repeated) !== 0) ? body : undefined;
  }
}

function callsIn(caller: IrFunction) {
  const packed = readingOf(caller);
  const places = placesIn(packed);
  const calls = new Map<IrInstr, { readonly row: number; readonly place: number }>();
  for (const row of packed.inOrder())
    if (packed.operationOf(row) === Kind.call) calls.set(packed.sources[row]!, { row, place: places[row]! });
  return calls;
}

/** Whether `fn` does nothing else with an object of `shape` as its argument `index`. */
function usesOnlyFields(fn: IrFunction, index: number, shape: IrClassShape, inVariable: boolean): boolean {
  const { holders, changes, others } = usesOfInstance(fn.params[index]!.value, shape, fn);
  if (isAnswered(holders, fn)) return false;
  if (inVariable) return changes.length === 0 && others.length === 0;
  const failing = failingCode(fn);
  return others.every((use) => failing.has(use));
}
