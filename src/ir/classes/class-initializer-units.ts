// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The calling convention of a class's initializer units (`class-initializers.ts` lowers their bodies): which
 * unit is one, the code it runs, and its parameters. They are the object the unit defines the fields of, as `this`,
 * and (#8356) the class's record where the class's definition keeps field keys in one (`emitClassValue`).
 *
 * Its contract, the entry of its lowering (`this-binding.ts`) and its body ask here, so this module imports none of
 * the class value modules, which are built on that entry.
 */
import type { ts } from "../../ts-api.js";
import {
  classFields,
  classInitializerPlacement,
  evaluatesFieldKeys,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFuncRef } from "../core/value-references.js";
import { irDynamic, type IrValueId } from "../nodes.js";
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

/** The scope name of the class's record: no identifier, so no source name reads it. */
export const CLASS_RECORD = "class.record";

/** The scope names of an initializer's parameters: the receiver, and the class's record where it has one. */
export const classInitializerNames = ({ node }: ClassInitializer): readonly string[] =>
  evaluatesFieldKeys(node) ? ["this", CLASS_RECORD] : ["this"];

/** An initializer unit's contract: its parameters, and no result. */
export function classInitializerContract(initializer: ClassInitializer): IrDirectCallSignature {
  return { params: classInitializerNames(initializer).map(() => irDynamic()), returnType: null };
}

/**
 * Run a class's initializer on `receiver`, with the class's record where it has one: its unit, or (#8329) a nested
 * class's closure.
 */
export function runInitializer(
  builder: IrFunctionBuilder,
  code: IrFuncRef | IrValueId,
  receiver: IrValueId,
  classRecord: IrValueId | undefined,
): void {
  const operands = classRecord === undefined ? [receiver] : [receiver, classRecord];
  if (typeof code === "number") builder.emitClosureCall(code, operands, irDynamic());
  else builder.emitCall(code, operands, null);
}

/** The source code an initializer unit runs. */
export const classInitializerCode = ({ node, placement }: ClassInitializer): readonly ts.Expression[] =>
  classFields(node, placement).flatMap(({ initializer }) => initializer ?? []);

/**
 * The scope name of a nested derived class's instance initializer, which its constructor's closure captures and runs
 * where `super(…)` returns: no identifier, and one of its own for each class a constructor may lie in.
 */
export const instanceInitializerName = (node: ts.ClassLikeDeclaration) => `initializer.${node.pos}`;

/** The scope entries of an initializer unit's parameters ({@link classInitializerContract}), which its scope starts with. */
export function classInitializerParameters(initializer: ClassInitializer, builder: IrFunctionBuilder) {
  return classInitializerNames(initializer).map((name) => {
    const value = builder.addParam(name, irDynamic());
    return [name, { kind: "local" as const, value, type: irDynamic() }] as const;
  });
}
