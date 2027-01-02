// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) Answers `class.instanceof` where the class of the object is known: a typed reference has its class or one
 * below that, and what `class.new` makes has exactly its own. (#10696) A new object is not null either, nor does it stand
 * for undefined.
 */
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { isA, isView } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrClassNew, IrValueId } from "../core/nodes.js";
import { type IrClassShape, type IrType, PROTOTYPE_SLOT } from "../core/types.js";
import { rewriteBlocks } from "./rewriting.js";

/** The class of an object, or where it is not `exact` one that it extends or has. */
export interface KnownClass {
  readonly shape: IrClassShape;
  readonly exact: boolean;
  /** It has a prototype. A new object without one stands for undefined (`sealed-values.ts`). */
  readonly isPresent: boolean;
}

/** What is known of parameters whose type does not say it. */
export type KnownParameters = ReadonlyMap<IrValueId, KnownClass>;

export type ClassOf = (value: IrValueId) => KnownClass | undefined;

/** Answers the class of a value of `fn`, or of the reference that it carries. */
export function classesIn(fn: IrFunction, parameters?: KnownParameters): ClassOf {
  const definitions = definitionsOf(fn);
  const types = irValueTypes(fn);
  return function classOf(value): KnownClass | undefined {
    const made = definitions.get(value);
    if (made?.kind === "class.new")
      return { shape: made.shape, exact: true, isPresent: hasPrototype(made, definitions) };
    const carried = isView(made) ? classOf(made.value) : parameters?.get(value);
    const type = types.get(value);
    return carried ?? (type?.kind === "class" ? { shape: type.shape, exact: false, isPresent: false } : undefined);
  };
}

/** Whether the new object has a prototype, which is its first field. */
export function hasPrototype({ args }: IrInstrClassNew, definitions: IrDefinitions): boolean {
  const prototype = definitions.get(args[0]!);
  return prototype?.kind !== "const" || prototype.value.kind !== "null";
}

/** `fn` without the tests whose answer the classes tell; the same reference if there is none. */
export function foldInstanceTests(fn: IrFunction, parameters?: KnownParameters): IrFunction {
  const definitions = definitionsOf(fn);
  const classOf = classesIn(fn, parameters);
  const answerTo = (test: IrInstr): boolean | undefined => {
    if (test.kind === "class.instanceof") {
      const known = classOf(test.value);
      return isA(known?.shape, test.targetShape.classId) || (known?.exact ? false : undefined);
    }
    if (test.kind !== "unary" || test.op !== "ref.is_null") return undefined;
    const tested = definitions.get(test.rand);
    const isPrototype = tested?.kind === "class.get" && tested.fieldName === PROTOTYPE_SLOT;
    return classOf(isPrototype ? tested.value : test.rand)?.isPresent ? false : undefined;
  };
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const value = answerTo(instr);
    if (value === undefined) return void out.push(instr);
    const { result, resultType, site } = instr;
    out.push({ kind: "const", value: { kind: "bool", value }, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
