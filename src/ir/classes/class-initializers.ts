// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The initializer units of a class value on the Prepared path: the code that adds its
 * private methods and accessors (#8385, `private-elements.ts`) and defines its fields (ClassFieldDefinitionEvaluation,
 * §15.7.10, and DefineField, §7.3.32), one unit for the instance elements and one for the static ones
 * (`class-instance-initializer`, `class-static-initializer`), made only where a class has them.
 *
 * An initializer is a method of its own: its scope is the class's, with a `this` and nothing of the constructor's, and
 * it is strict as all class code. So a unit is lowered from a synthetic function without a statement (`makeUnitSynthetic`)
 * and takes what `class-initializer-units.ts` says.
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
import { classFields, classHeritage, evaluatedKey, isPrivateField, privateMethods } from "../../shared/class-syntax.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../nodes.js";
import { elementKeyFunctionName } from "../objects/element-key.js";
import { recordSlot } from "../objects/realm-record.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import type { ClassInitializer } from "./class-initializer-units.js";
import { classRecordName } from "./class-record.js";
import { defineElement, fieldKeySlot, literalNameKey } from "./class-values.js";
import type { FrameScope } from "./derived-constructors.js";
import { addPrivateMethods } from "./private-elements.js";
import { addPrivateField } from "./private-fields.js";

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
  const home = b.emitCoerceToExternref(scope.get("this")!.value!);
  const record = scope.get(classRecordName(node))?.value;
  if (placement === "instance" && privateMethods(node, placement).length > 0) addPrivateMethods(b, home, record!);
  // A derived class's `this` is any object its base constructor returns; a base class's is the one [[Construct]] made.
  const homeKind = placement === "instance" && classHeritage(node) ? "any" : "ordinary";
  for (const field of classFields(node, placement)) {
    const { name, initializer } = field;
    const key = evaluatedKey(name) && recordSlot(b, record!, fieldKeySlot(node, field));
    const names = key !== undefined && initializer && isAnonymousFunctionDefinition(initializer);
    const value = initializer
      ? initializerValue(initializer, names ? elementKeyFunctionName(b, key) : undefined)
      : b.emitDynUndefined(JS_TAG_IDS.Undefined);
    if (isPrivateField(field)) {
      addPrivateField(b, home, record!, field, value);
      continue;
    }
    const property = key === undefined ? literalNameKey(b, name) : b.emitCoerceToExternref(key);
    const descriptor = { field: "value", value, enumerable: true } as const;
    defineElement(b, home, property, descriptor, homeKind);
  }
}
