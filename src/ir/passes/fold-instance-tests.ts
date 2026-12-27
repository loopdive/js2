// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) Answers `class.instanceof` where the class of the object is known: a typed reference has its class or one
 * below that, and what `class.new` makes has exactly its own.
 */
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IrFunction, IrValueId } from "../core/nodes.js";
import type { IrClassShape, IrType } from "../core/types.js";
import { rewriteBlocks } from "./rewriting.js";

/** The class of an object, or where it is not `exact` one that it extends or has. */
export interface KnownClass {
  readonly shape: IrClassShape;
  readonly exact: boolean;
}

/** What is known of parameters whose type does not say it. */
export type KnownParameters = ReadonlyMap<IrValueId, KnownClass>;

/** The class of `value`, or of the reference that it carries. */
export function knownClassOf(
  value: IrValueId,
  definitions: IrDefinitions,
  types: ReadonlyMap<IrValueId, IrType>,
  parameters?: KnownParameters,
): KnownClass | undefined {
  const made = definitions.get(value);
  if (made?.kind === "class.new") return { shape: made.shape, exact: true };
  const isCarrier = made?.kind === "coerce.to_externref" || made?.kind === "coerce.from_externref";
  const carried = isCarrier ? knownClassOf(made.value, definitions, types, parameters) : parameters?.get(value);
  const type = types.get(value);
  return carried ?? (type?.kind === "class" ? { shape: type.shape, exact: false } : undefined);
}

export function isOrExtends(shape: IrClassShape, target: IrClassId): boolean {
  for (let at: IrClassShape | undefined = shape; at; at = at.parent) if (at.classId === target) return true;
  return false;
}

/** `fn` without the tests whose answer the classes tell; the same reference if there is none. */
export function foldInstanceTests(fn: IrFunction, parameters?: KnownParameters): IrFunction {
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const known =
      instr.kind === "class.instanceof"
        ? knownClassOf(instr.value, definitionsOf(fn), irValueTypes(fn), parameters)
        : undefined;
    if (instr.kind !== "class.instanceof" || !known) return void out.push(instr);
    const value = isOrExtends(known.shape, instr.targetShape.classId);
    if (!value && !known.exact) return void out.push(instr);
    const { result, resultType, site } = instr;
    out.push({ kind: "const", value: { kind: "bool", value }, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
