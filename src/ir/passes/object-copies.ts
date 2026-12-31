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
import { failingCode } from "./failing-code.js";
import { type KnownClass, knownClassOf, type KnownParameters } from "./fold-instance-tests.js";
import type { InlineBody } from "./inline-small.js";
import { objectVariables } from "./object-variables.js";
import { isAnswered, isPlainCreation, usesOfInstance } from "./instance-uses.js";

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

/** The calls to copy, for the `objects` of `caller` and those that it makes itself. */
export function copiesThatSpareObjects(
  caller: IrFunction,
  objects: KnownParameters,
  bodyOf: BodyOf,
): ReadonlyMap<IrInstr, InlineBody> {
  const definitions = definitionsOf(caller);
  const failing = failingCode(caller);
  const shapes = new Map<IrValueId, IrClassShape>();
  for (const [value, { shape, exact }] of objects) if (exact) shapes.set(value, shape);
  for (const made of functionContents(caller).ofKind("class.new"))
    if (isPlainCreation(made, caller)) shapes.set(made.result!, made.shape);
  if (shapes.size === 0) return new Map();

  const types = irValueTypes(caller);
  const bodies = new Map<IrInstr, InlineBody | undefined>();
  const bodyFor = (call: IrInstrCall): InlineBody | undefined => {
    if (!bodies.has(call))
      bodies.set(
        call,
        bodyOf(call, (value) => knownClassOf(value, definitions, types, objects)),
      );
    return bodies.get(call);
  };
  const copies = new Map<IrInstr, InlineBody>();
  const copy = (instr: IrInstr | undefined): void => {
    const body = instr?.kind === "call" && !failing.has(instr) ? bodyFor(instr) : undefined;
    if (body) copies.set(instr!, body);
  };
  /** Whether a copy leaves nothing of the use but reads of fields, and writes where the object `mayChange`. */
  const isSpared = (use: IrInstr, shape: IrClassShape, holders: ReadonlySet<IrValueId>, mayChange: boolean) => {
    if (failing.has(use)) return true;
    const body = use.kind === "call" ? bodyFor(use) : undefined;
    return (
      body !== undefined &&
      (use as IrInstrCall).args.every(
        (arg, index) => !holders.has(arg) || usesOnlyFields(body.fn, index, shape, mayChange),
      )
    );
  };

  const inVariables = new Set<IrValueId>();
  for (const variable of objectVariables(caller, (value) => shapes.get(value))) {
    const { shape, holders, others } = variable;
    if (!others.every((use) => !failing.has(use) && isSpared(use, shape, holders, false))) continue;
    others.forEach(copy);
    for (const object of variable.objects) {
      inVariables.add(object);
      copy(definitions.get(object));
    }
  }
  for (const [value, shape] of shapes) {
    if (inVariables.has(value)) continue;
    const { holders, others } = usesOfInstance(value, shape, caller);
    const made = definitions.get(value);
    // The caller of this function can go without an object that is answered, once its constructor's body is here.
    if (isAnswered(holders, caller) && (others.length === 0 || made?.kind !== "class.new")) continue;
    if (!others.every((use) => isSpared(use, shape, holders, true))) continue;
    copy(made);
    others.forEach(copy);
  }
  return copies;
}

/** Whether `fn` does nothing else with an object of `shape` as its argument `index`. */
function usesOnlyFields(fn: IrFunction, index: number, shape: IrClassShape, mayChange: boolean): boolean {
  const { holders, changes, others } = usesOfInstance(fn.params[index]!.value, shape, fn);
  if (isAnswered(holders, fn) || (changes.length > 0 && !mayChange)) return false;
  const failing = failingCode(fn);
  return others.every((use) => failing.has(use));
}
