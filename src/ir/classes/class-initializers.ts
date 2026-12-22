// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The initializer units of a class value on the Prepared path: the code that defines its fields
 * (ClassFieldDefinitionEvaluation, §15.7.10, and DefineField, §7.3.32), one unit for the instance fields and one for
 * the static ones (`class-instance-initializer`, `class-static-initializer`), made only where a class has them.
 *
 * An initializer is a method of its own: its scope is the class's, with a `this` and nothing of the constructor's, and
 * it is strict as all class code. So a unit is lowered from no source function ({@link makeClassInitializerSynthetic})
 * and takes the object it defines the fields of as `this`. (#8356) A field's computed key is evaluated and converted
 * once, by the class's definition, which keeps it in the class's record (`emitClassValue`); the units of such a class
 * take that record too.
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
import { classFields, evaluatedKey, evaluatesFieldKeys, type ClassPlacement } from "../../shared/class-syntax.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { elementKeyFunctionName } from "../objects/element-key.js";
import { recordSlot } from "../objects/realm-record.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { defineElement, fieldKeySlot, literalElementKey } from "./class-values.js";
import type { FrameScope } from "./derived-constructors.js";

/** Which initializer unit a body is lowered for. */
export interface ClassInitializer {
  readonly node: ts.ClassLikeDeclaration;
  readonly placement: ClassPlacement;
}

/** The scope names of an initializer unit's parameters: the receiver, and the class's record where it has one. */
const parameterNames = ({ node }: ClassInitializer): readonly string[] =>
  evaluatesFieldKeys(node) ? ["this", CLASS_RECORD] : ["this"];

/** No identifier, so no source name reads it. */
const CLASS_RECORD = "class.record";

/** An initializer unit's contract: its parameters, and no result. */
export function classInitializerContract(initializer: ClassInitializer): IrDirectCallSignature {
  return { params: parameterNames(initializer).map(() => irDynamic()), returnType: null };
}

/** The source code an initializer unit runs. */
export const classInitializerCode = ({ node, placement }: ClassInitializer): readonly ts.Expression[] =>
  classFields(node, placement).flatMap(({ initializer }) => initializer ?? []);

/** The function an initializer unit is lowered from: no statement, as {@link emitClassInitializer} makes its body. */
export const makeClassInitializerSynthetic = (name: string): ts.FunctionDeclaration =>
  ts.factory.createFunctionDeclaration(
    undefined,
    undefined,
    name,
    undefined,
    [],
    undefined,
    ts.factory.createBlock([]),
  );

/** The scope entries of an initializer unit's parameters ({@link classInitializerContract}), which its scope starts with. */
export function classInitializerParameters(initializer: ClassInitializer, builder: IrFunctionBuilder) {
  return parameterNames(initializer).map((name) => {
    const value = builder.addParam(name, irDynamic());
    return [name, { kind: "local" as const, value, type: irDynamic() }] as const;
  });
}

/** An initializer unit's body: DefineField of each of its fields on the receiver, in order. */
export function emitClassInitializer(
  b: IrFunctionBuilder,
  { node, placement }: ClassInitializer,
  scope: FrameScope,
  /** The initializer's value; an anonymous function whose key was evaluated takes `functionName`. */
  initializerValue: (initializer: ts.Expression, functionName: IrValueId | undefined) => IrValueId,
): void {
  const home = b.emitCoerceToExternref(scope.get("this")!.value!);
  for (const field of classFields(node, placement)) {
    const { name, initializer } = field;
    const key = evaluatedKey(name) && recordSlot(b, scope.get(CLASS_RECORD)!.value!, fieldKeySlot(field));
    const names = key !== undefined && initializer && isAnonymousFunctionDefinition(initializer);
    const value = initializer
      ? initializerValue(initializer, names ? elementKeyFunctionName(b, key) : undefined)
      : b.emitDynUndefined(JS_TAG_IDS.Undefined);
    defineElement(b, home, key === undefined ? literalElementKey(b, name) : b.emitCoerceToExternref(key), {
      field: "value",
      value,
      enumerable: true,
    });
  }
}
