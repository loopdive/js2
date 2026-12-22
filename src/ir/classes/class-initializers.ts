// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The initializer units of a class value on the Prepared path: the code that adds its
 * private methods and accessors (#8385, `private-elements.ts`) and defines its fields (ClassFieldDefinitionEvaluation,
 * §15.7.10, and DefineField, §7.3.32), one unit for the instance elements and one for the static ones
 * (`class-instance-initializer`, `class-static-initializer`), made only where a class has them.
 *
 * An initializer is a method of its own: its scope is the class's, with a `this` and nothing of the constructor's, and
 * it is strict as all class code. So a unit is lowered from a synthetic function without a statement (`makeUnitSynthetic`)
 * and takes the object it defines the fields of as `this`. (#8356) A field's computed key is evaluated and converted
 * once, by the class's definition, which keeps it in the class's record (`class-record.ts`); the units of a class with a
 * record take it too.
 *
 * - The static unit runs at the end of the class's definition (§15.7.14 step 31, `class-values.ts`).
 * - The instance unit is InitializeInstanceElements (§7.3.34). A base class's [[Construct]] runs it before the
 *   constructor's code (§10.2.2 step 6), so its trampoline does (`function-declaration-values.ts`), and an implicit
 *   derived constructor's after its `super(...args)`; an explicit one runs it where `super(…)` returns (§13.3.7.1
 *   step 12, `derived-constructors.ts`).
 *
 * A field is its own data property, writable, enumerable and configurable, made by [[DefineOwnProperty]]
 * (CreateDataPropertyOrThrow): no setter of the prototype chain runs.
 */
import { ts } from "../../ts-api.js";
import {
  classFields,
  classInitializerPlacement,
  evaluatedKey,
  isPrivateField,
  privateMethods,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFuncRef } from "../core/value-references.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { elementKeyFunctionName } from "../objects/element-key.js";
import { recordSlot } from "../objects/realm-record.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { CLASS_RECORD, holdsClassRecord } from "./class-record.js";
import { defineElement, fieldKeySlot, literalNameKey } from "./class-values.js";
import { classHeritage, type FrameScope } from "./derived-constructors.js";
import { addPrivateField, addPrivateMethods } from "./private-elements.js";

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

/** The scope names of an initializer unit's parameters: the receiver, and the class's record where it has one. */
const parameterNames = ({ node }: ClassInitializer): readonly string[] =>
  holdsClassRecord(node) ? ["this", CLASS_RECORD] : ["this"];

/** Run a class's initializer unit on `receiver`, with the class's record where it has one. */
export const runInitializer = (
  builder: IrFunctionBuilder,
  unit: IrFuncRef,
  receiver: IrValueId,
  classRecord: IrValueId | undefined,
) => builder.emitCall(unit, classRecord === undefined ? [receiver] : [receiver, classRecord], null);

/** An initializer unit's contract: its parameters, and no result. */
export function classInitializerContract(initializer: ClassInitializer): IrDirectCallSignature {
  return { params: parameterNames(initializer).map(() => irDynamic()), returnType: null };
}

/** The source code an initializer unit runs. */
export const classInitializerCode = ({ node, placement }: ClassInitializer): readonly ts.Expression[] =>
  classFields(node, placement).flatMap(({ initializer }) => initializer ?? []);

/** The scope entries of an initializer unit's parameters ({@link classInitializerContract}), which its scope starts with. */
export function classInitializerParameters(initializer: ClassInitializer, builder: IrFunctionBuilder) {
  return parameterNames(initializer).map((name) => {
    const value = builder.addParam(name, irDynamic());
    return [name, { kind: "local" as const, value, type: irDynamic() }] as const;
  });
}

/**
 * An initializer unit's body: (#8385) PrivateMethodOrAccessorAdd of its placement's private methods and accessors, then
 * DefineField of each of its fields, on the receiver, in order: (#8458) PrivateFieldAdd of a private one.
 */
export function emitClassInitializer(
  b: IrFunctionBuilder,
  { node, placement }: ClassInitializer,
  scope: FrameScope,
  /** The initializer's value; an anonymous function whose key was evaluated takes `functionName`. */
  initializerValue: (initializer: ts.Expression, functionName: IrValueId | undefined) => IrValueId,
): void {
  if (privateMethods(node, placement).length > 0) addPrivateMethods(b, scope, placement);
  const home = b.emitCoerceToExternref(scope.get("this")!.value!);
  // A derived class's `this` is any object its base constructor returns; a base class's is the one [[Construct]] made.
  const homeKind = placement === "instance" && classHeritage(node) ? "any" : "ordinary";
  for (const field of classFields(node, placement)) {
    const { name, initializer } = field;
    const key = evaluatedKey(name) && recordSlot(b, scope.get(CLASS_RECORD)!.value!, fieldKeySlot(node, field));
    const names = key !== undefined && initializer && isAnonymousFunctionDefinition(initializer);
    const value = initializer
      ? initializerValue(initializer, names ? elementKeyFunctionName(b, key) : undefined)
      : b.emitDynUndefined(JS_TAG_IDS.Undefined);
    if (isPrivateField(field)) {
      addPrivateField(b, scope, field, value);
      continue;
    }
    const property = key === undefined ? literalNameKey(b, name) : b.emitCoerceToExternref(key);
    const descriptor = { field: "value", value, enumerable: true } as const;
    defineElement(b, home, property, descriptor, homeKind);
  }
}
