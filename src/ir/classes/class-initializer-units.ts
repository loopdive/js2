// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The calling convention of a class's initializer units (`class-initializers.ts` lowers their bodies): which
 * unit is one, the code it runs, and its parameters. They are the object the unit defines the fields of, as `this`, then
 * the property key of each field whose key the class definition evaluated.
 *
 * Its contract, the entry of its lowering (`this-binding.ts`) and its body ask here, so this module imports none of
 * the class value modules, which are built on that entry.
 */
import type { ts } from "../../ts-api.js";
import {
  classFields,
  classInitializerPlacement,
  evaluatedKey,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrFuncRef, type IrValueId } from "../nodes.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";

/** Which initializer unit a body is lowered for. */
export interface ClassInitializer {
  readonly node: ts.ClassLikeDeclaration;
  readonly placement: ClassPlacement;
}

/** The initializer unit `unit` is; none for a unit of any other kind. */
export function classInitializerOf(
  { declarationByUnitId }: Pick<IrPlanningIdentityContext, "declarationByUnitId">,
  { id, kind }: Pick<IrUnitRecord, "id" | "kind">,
): ClassInitializer | undefined {
  const placement = classInitializerPlacement(kind);
  return placement && { node: declarationByUnitId.get(id) as ts.ClassLikeDeclaration, placement };
}

const evaluatedFields = ({ node, placement }: ClassInitializer) =>
  classFields(node, placement).filter((field) => evaluatedKey(field.name));

/** An initializer unit's contract: the receiver and each evaluated key, and no result. */
export function classInitializerContract(initializer: ClassInitializer): IrDirectCallSignature {
  return { params: [irDynamic(), ...evaluatedFields(initializer).map(() => irDynamic())], returnType: null };
}

/** The source code an initializer unit runs. */
export const classInitializerCode = ({ node, placement }: ClassInitializer): readonly ts.Expression[] =>
  classFields(node, placement).flatMap(({ initializer }) => initializer ?? []);

/** Runs an initializer on `operands` ({@link classInitializerContract}): its unit, or (#8329) a nested class's closure. */
export function runInitializer(
  b: IrFunctionBuilder,
  code: IrFuncRef | IrValueId,
  operands: readonly IrValueId[],
): void {
  if (typeof code === "number") b.emitClosureCall(code, operands, irDynamic());
  else b.emitCall(code, operands, null);
}

/**
 * The scope name of a nested derived class's instance initializer, which its constructor's closure captures and runs
 * where `super(…)` returns: no identifier, and one of its own for each class a constructor may lie in.
 */
export const instanceInitializerName = (node: ts.ClassLikeDeclaration) => `initializer.${node.pos}`;

/** The scope name of an evaluated key's parameter: no identifier, so no source name reads it. */
export const keyName = (index: number) => `key.${index}`;

/** The scope names of an initializer's parameters ({@link classInitializerContract}). */
export const classInitializerNames = (initializer: ClassInitializer): readonly string[] => [
  "this",
  ...evaluatedFields(initializer).map((_, index) => keyName(index)),
];

/** The scope entries of an initializer unit's parameters ({@link classInitializerContract}), which its scope starts with. */
export function classInitializerParameters(initializer: ClassInitializer, builder: IrFunctionBuilder) {
  return classInitializerNames(initializer).map((name) => {
    const value = builder.addParam(name, irDynamic());
    return [name, { kind: "local" as const, value, type: irDynamic() }] as const;
  });
}
