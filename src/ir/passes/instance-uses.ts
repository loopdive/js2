// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9936) What a function does with an instance: only with its fields, or something that needs the instance itself. */
import { instructionsUsing } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { isA, isKindQuestion } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrClassNew, IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrClassShape, type IrType } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import { hasPrototype } from "./fold-instance-tests.js";

/** Whether it runs no constructor, and the instance does not stand for undefined. */
export const isPlainCreation = (creation: IrInstrClassNew, fn: IrFunction): boolean =>
  !creation.target && hasPrototype(creation, definitionsOf(fn));

/** Whether the end of a block hands on one of the values. */
export function isAnswered(holders: ReadonlySet<IrValueId>, fn: IrFunction): boolean {
  const { isPassedOn } = usersIn(fn);
  return [...holders].some((holder) => isPassedOn[holder]);
}

export interface InstanceUses {
  /** The values that hold the instance. */
  readonly holders: ReadonlySet<IrValueId>;
  /** The writes of its fields. */
  readonly changes: readonly IrInstr[];
  /** What is no {@link isFieldUse}. */
  readonly others: readonly IrInstr[];
}

/** What `fn` does with the instance of `shape` that is in `value`. A field has a value of type `typeOf` at first. */
export function usesOfInstance(
  value: IrValueId,
  shape: IrClassShape,
  fn: IrFunction,
  typeOf = (index: number): IrType | undefined => shape.fields[index]!.type,
): InstanceUses {
  const usersOf = instructionsUsing(fn);
  const holders = new Set([value]);
  const uses: IrInstr[] = [];
  // The set grows while it is walked.
  for (const holder of holders)
    for (const user of usersOf(holder)) {
      if (user.kind === "coerce.to_externref" || isCastWithin(shape, user)) holders.add(user.result!);
      else uses.push(user);
    }
  const others = uses.filter((use) => !isFieldUse(use, shape, holders, typeOf));
  return { holders, changes: uses.filter((use) => use.kind === "class.set" && !others.includes(use)), others };
}

/** Whether the cast gives a reference to an instance of `shape`, and not a trap. */
function isCastWithin(shape: IrClassShape, { kind, resultType: type }: IrInstr): boolean {
  if (kind !== "coerce.from_externref") return false;
  if (type?.kind === "class") return isA(shape, type.shape.classId);
  const named = type?.kind === "val" ? type.typeRef?.binding : undefined;
  return named?.kind === "class" && isA(shape, named.classId);
}

function isFieldUse(
  use: IrInstr,
  shape: IrClassShape,
  holders: ReadonlySet<IrValueId>,
  typeOf: (index: number) => IrType | undefined,
): boolean {
  // `foldInstanceTests` answers each test of a new object.
  if (use.kind === "class.instanceof") return true;
  if (use.kind !== "class.get" && use.kind !== "class.set") return isKindQuestion(use);
  // Then another object keeps it.
  if (use.kind === "class.set" && holders.has(use.newValue)) return false;
  const index = shape.fields.findIndex(({ name }) => name === use.fieldName);
  // A slot has a `val` type, so a store to a string or an array keeps the instance.
  if (use.kind === "class.set") return shape.fields[index]!.type.kind === "val";
  const given = typeOf(index);
  return given !== undefined && irTypeEquals(given, use.resultType!);
}
