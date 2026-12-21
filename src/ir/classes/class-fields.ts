// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The fields of a class value on the Prepared path (`class-values.ts`): ClassFieldDefinitionEvaluation
 * (§15.7.10) and DefineField (§7.3.32).
 *
 * - A static field is defined on the constructor by the code that evaluates the class, after every method and
 *   accessor (§15.7.14 step 31), with the class as its initializer's `this`.
 * - An instance field is defined by the class's constructor unit (InitializeInstanceElements, §7.3.34): at its entry
 *   for a base class, before any parameter is bound (§10.2.2 step 6), and where `super(…)` returns for a derived one
 *   (§13.3.7.1 step 12). A class without a `constructor` has its implicit constructor as that unit
 *   (`shared/class-field-syntax.ts`): it takes the object as its one parameter, from its class's trampoline
 *   (`function-declaration-values.ts`), which runs a derived class's `super(...args)` first.
 *
 * A field is its own data property, writable, enumerable and configurable, made by [[DefineOwnProperty]]
 * (CreateDataPropertyOrThrow): no setter of the prototype chain runs.
 */
import type { ts } from "../../ts-api.js";
import { classFields } from "../../shared/class-field-syntax.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

/** An implicit constructor unit's contract: the object whose fields it defines, and no result. */
export const IMPLICIT_CONSTRUCTOR_CONTRACT: IrDirectCallSignature = Object.freeze({
  params: Object.freeze([]),
  returnType: null,
  leadingInstance: true,
});

/** What a field definition is made with: its key, its initializer's value and the define of its home. */
export interface ClassFieldHost {
  readonly builder: IrFunctionBuilder;
  /** The field's property key, as the realm's define takes it, and a computed key's part of a function name. */
  fieldKey(field: ts.PropertyDeclaration): { readonly value: IrValueId; readonly functionName?: IrValueId };
  /** The initializer's value, with `receiver` as its `this`; an anonymous function takes `functionName`. */
  initializerValue(initializer: ts.Expression, receiver: IrValueId, functionName: IrValueId | undefined): IrValueId;
  /** CreateDataPropertyOrThrow(`home`, `key`, `value`). */
  defineField(home: IrValueId, key: IrValueId, value: IrValueId): void;
}

/** A field whose key is already evaluated: a static field's, between its class element and its definition. */
export interface KeyedClassField {
  readonly field: ts.PropertyDeclaration;
  readonly key: ReturnType<ClassFieldHost["fieldKey"]>;
}

/** DefineField of each of `fields` on `receiver`, in order: its initializer's value, or `undefined` without one. */
export function emitFieldDefinitions(
  cx: ClassFieldHost,
  fields: readonly KeyedClassField[],
  receiver: IrValueId,
): void {
  const b = cx.builder;
  const home = b.emitCoerceToExternref(receiver);
  for (const { field, key } of fields) {
    const value = field.initializer
      ? cx.initializerValue(field.initializer, receiver, key.functionName)
      : b.emitDynUndefined(JS_TAG_IDS.Undefined);
    cx.defineField(home, key.value, b.emitCoerceToExternref(value));
  }
}

/** InitializeInstanceElements of `node`'s fields on `receiver`: each key, then its definition. */
export function emitInstanceFields(cx: ClassFieldHost, node: ts.ClassLikeDeclaration, receiver: IrValueId): void {
  emitFieldDefinitions(
    cx,
    classFields(node, "instance").map((field) => ({ field, key: cx.fieldKey(field) })),
    receiver,
  );
}
