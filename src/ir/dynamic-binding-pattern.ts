// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7928) A binding pattern over a dynamic value on the Prepared path (§8.6.2 BindingInitialization, §14.3.3):
// nested object and array patterns, element defaults and computed keys, read by ordinary [[Get]]s. An array pattern
// runs as the realm array's default iterator runs it (the precondition the dynamic for-of uses, `IR_DYN_FOR_OF_ARRAY`):
// each step reads the length, then the index, in pattern order; (#8109) in a program that may iterate by the protocol
// it runs the iteration's steps (`dynamic-iteration.ts`), which close the iterator. from-ast owns the leaf bindings
// and the lowering of an initializer or a computed key.
import { FULL_DATA_DESCRIPTOR } from "../shared/contracts/descriptor-word.js";
import { IR_DYN_FOR_OF_ARRAY, IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../shared/contracts/dynamic-for-of-helper.js";
import { ts } from "../ts-api.js";
import { type BindingLeaf, isBindingLeaf } from "./binding-pattern-plan.js";
import { irBool } from "./boolean-brand.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irRuntimeFuncRef } from "./callable-bindings.js";
import { emitDefineDataProperty } from "./define-data-property.js";
import { iterateDynamic } from "./dynamic-iteration.js";
import { dynamicIndexRead } from "./dynamic-member-keys.js";
import { JS_TAG_IDS } from "./js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import { demoteToLegacy } from "./outcomes.js";
import { lowerDynamicDefault } from "./parameter-entry-bindings.js";
import { ARRAY_LITERAL_HELPER, REALM_TYPE_ERROR } from "./program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIfNullish } from "./throw-type-error.js";

const F64 = irVal({ kind: "f64" });

export interface DynamicPatternHost {
  readonly builder: IrFunctionBuilder;
  /** A default or a computed key, as a dynamic value. */
  lowerDynamic(expression: ts.Expression): IrValueId;
  /** Bind one leaf the way its declaration binds a name. */
  bind(leaf: BindingLeaf, value: IrValueId): void;
  readonly funcName: string;
  /** (#8109) An array pattern iterates by the protocol (`iteratesByProtocol`), else as a realm array. */
  readonly iteratesByProtocol: boolean;
}

/** A caught value may be any iterable. Array patterns need its actual iterator. */
export function isObjectCatchPattern(name: ts.BindingName): name is ts.ObjectBindingPattern {
  return (
    ts.isObjectBindingPattern(name) &&
    name.elements.every((element) => ts.isIdentifier(element.name) || isObjectCatchPattern(element.name))
  );
}

/** Bind every leaf of `pattern` from the dynamic `source`, in pattern order. */
export function lowerDynamicBindingPattern(
  pattern: ts.BindingPattern,
  source: IrValueId,
  host: DynamicPatternHost,
): void {
  const { builder } = host;
  if (ts.isObjectBindingPattern(pattern)) {
    // §14.3.3.1: RequireObjectCoercible before the first property is read, also for an empty pattern.
    emitThrowTypeErrorIfNullish(builder, source, "Cannot destructure 'null' or 'undefined'", REALM_TYPE_ERROR);
    for (const element of pattern.elements) {
      refuseObjectRest(element, host);
      lowerElement(element, builder.emitDynMemberGet(source, propertyKey(element, host)), host);
    }
    return;
  }
  if (host.iteratesByProtocol) {
    iterateDynamic(builder, source, (iteration) => lowerArrayElements(pattern, iteration, host));
    return;
  }
  const array = builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [source], irDynamic())!;
  const done = builder.declareSlot("__pattern_done", { kind: "i32" });
  builder.emitSlotWrite(done, builder.emitConst({ kind: "bool", value: false }, irBool()));
  lowerArrayElements(
    pattern,
    {
      step: (at) => arrayIteratorStep(array, done, at(), builder),
      value: (at) => dynamicIndexRead(builder, array, at()),
    },
    host,
  );
}

/**
 * How an array pattern steps its source's iterator (§8.6.3 IteratorBindingInitialization), at the position of the
 * value a step yields: a realm array's walk reads that index, an iteration by the protocol (`dynamic-iteration.ts`)
 * does not ask it.
 */
interface PatternSteps {
  /** IteratorStep: whether a value comes; once none came, none comes again. */
  readonly step: (at: () => IrValueId) => IrValueId;
  /** IteratorValue of the step that came at the same position. */
  readonly value: (at: () => IrValueId) => IrValueId;
}

/** Bind the elements of the array `pattern` from `steps`, in pattern order: an elision steps, a rest takes the rest. */
function lowerArrayElements(pattern: ts.ArrayBindingPattern, steps: PatternSteps, host: DynamicPatternHost): void {
  const { builder } = host;
  pattern.elements.forEach((element, index) => {
    if (!ts.isOmittedExpression(element) && element.dotDotDotToken) {
      lowerElement(element, arrayRest(steps, index, builder), host);
      return;
    }
    let position: IrValueId | undefined;
    const at = () => (position ??= builder.emitConst({ kind: "f64", value: index }, F64));
    const live = steps.step(at);
    if (ts.isOmittedExpression(element)) return;
    const raw = builder.emitIfElseValue(
      live,
      () => steps.value(at),
      () => builder.emitDynUndefined(),
      irDynamic(),
    );
    lowerElement(element, raw, host);
  });
}

/**
 * One %ArrayIteratorPrototype%.next step (§22.1.5.2.1), elisions included: whether `index` yields a value. Each step
 * reads the length afresh (a default may grow the array); once past it the iterator is done for good, so a later
 * step yields nothing even where the array has grown.
 */
function arrayIteratorStep(array: IrValueId, done: number, index: IrValueId, builder: IrFunctionBuilder): IrValueId {
  const live = builder.emitIfElseValue(
    builder.emitSlotRead(done),
    () => builder.emitConst({ kind: "bool", value: false }, irBool()),
    () => {
      const length = builder.emitCall(irRuntimeFuncRef(IR_DYN_LENGTH_OF_ARRAY_LIKE), [array], F64)!;
      return builder.emitBinary("f64.lt", index, length, irBool());
    },
    irBool(),
  );
  builder.emitSlotWrite(done, builder.emitUnary("i32.eqz", live, irBool()));
  return live;
}

/**
 * A rest element (§8.6.2 BindingRestElement): a new realm array of the values the remaining steps yield, each one
 * created as an own data property (CreateDataPropertyOrThrow), so a setter on %Array.prototype% is not called.
 */
function arrayRest(steps: PatternSteps, from: number, builder: IrFunctionBuilder): IrValueId {
  const zero = builder.emitConst({ kind: "f64", value: 0 }, F64);
  const rest = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [zero], irDynamic())!;
  const count = builder.declareSlot("__pattern_rest_count", { kind: "f64" });
  builder.emitSlotWrite(count, zero);
  const position = () =>
    builder.emitBinary(
      "f64.add",
      builder.emitSlotRead(count),
      builder.emitConst({ kind: "f64", value: from }, F64),
      F64,
    );
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = steps.step(position);
  });
  const body = builder.collectBodyInstrs(() => {
    const key = builder.emitDynToString(builder.emitBox(builder.emitSlotRead(count), irDynamic(JS_TAG_IDS.NumberF64)));
    const value = steps.value(position);
    emitDefineDataProperty(
      builder,
      builder.emitCoerceToExternref(rest),
      builder.emitCoerceToExternref(key),
      builder.emitCoerceToExternref(value),
      FULL_DATA_DESCRIPTOR,
    );
  });
  const update = builder.collectBodyInstrs(() => {
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.emitSlotWrite(count, builder.emitBinary("f64.add", builder.emitSlotRead(count), one, F64));
  });
  builder.emitForLoop({ cond, condValue, body, update, loopLabel: builder.freshLoopLabel() });
  return rest;
}

function lowerElement(element: ts.BindingElement, raw: IrValueId, host: DynamicPatternHost): void {
  const { initializer } = element;
  const value = initializer ? lowerDynamicDefault(host.builder, raw, () => host.lowerDynamic(initializer)) : raw;
  if (isBindingLeaf(element)) host.bind(element, value);
  else lowerDynamicBindingPattern(element.name as ts.BindingPattern, value, host);
}

/** The property an object-pattern element reads: its literal name, or its computed key's value. */
function propertyKey(element: ts.BindingElement, host: DynamicPatternHost): IrValueId {
  const name = element.propertyName ?? element.name;
  if (ts.isComputedPropertyName(name)) return host.lowerDynamic(name.expression);
  if (!ts.isIdentifier(name) && !ts.isStringLiteral(name) && !ts.isNumericLiteral(name))
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: object pattern key kind ${ts.SyntaxKind[name.kind]} (${host.funcName})`,
    );
  const text = ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text;
  return host.builder.emitBox(host.builder.emitStringConst(text), irDynamic(JS_TAG_IDS.String));
}

/** An object rest element (ES2018 CopyDataProperties without the keys read before it): not lowered yet. */
function refuseObjectRest(element: ts.BindingElement, host: DynamicPatternHost): void {
  if (element.dotDotDotToken)
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: object rest element in a dynamic binding pattern (${host.funcName})`,
    );
}
