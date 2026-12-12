// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7928) A binding pattern over a dynamic value on the Prepared path (§8.6.2 BindingInitialization, §14.3.3):
// nested object and array patterns, element defaults and computed keys, read by ordinary [[Get]]s. An array pattern
// runs as the realm array's default iterator runs it (the precondition the dynamic for-of uses, `IR_DYN_FOR_OF_ARRAY`):
// each step reads the length, then the index, in pattern order. from-ast owns the leaf bindings and the lowering of
// an initializer or a computed key.
import { IR_DYN_FOR_OF_ARRAY, IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../shared/contracts/dynamic-for-of-helper.js";
import { ts } from "../ts-api.js";
import { type BindingLeaf, isBindingLeaf } from "./binding-pattern-plan.js";
import { irBool } from "./boolean-brand.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irRuntimeFuncRef } from "./callable-bindings.js";
import { dynamicIndexRead } from "./dynamic-member-keys.js";
import { JS_TAG_IDS } from "./js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import { demoteToLegacy } from "./outcomes.js";
import { lowerDynamicDefault } from "./parameter-entry-bindings.js";
import { emitThrowTypeErrorIfNullish } from "./throw-type-error.js";

const F64 = irVal({ kind: "f64" });

/** (#7844) The realm's TypeError, which a source `catch` reads as a dynamic value. */
const REALM_TYPE_ERROR = "js.object.create-type-error";

export interface DynamicPatternHost {
  readonly builder: IrFunctionBuilder;
  /** A default or a computed key, as a dynamic value. */
  lowerDynamic(expression: ts.Expression): IrValueId;
  /** Bind one leaf the way its declaration binds a name. */
  bind(leaf: BindingLeaf, value: IrValueId): void;
  readonly funcName: string;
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
      refuseRest(element, host);
      lowerElement(element, builder.emitDynMemberGet(source, propertyKey(element, host)), host);
    }
    return;
  }
  const array = builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [source], irDynamic())!;
  const done = builder.declareSlot("__pattern_done", { kind: "i32" });
  builder.emitSlotWrite(done, builder.emitConst({ kind: "bool", value: false }, irBool()));
  pattern.elements.forEach((element, index) => {
    const position = builder.emitConst({ kind: "f64", value: index }, F64);
    const live = arrayIteratorStep(array, done, position, builder);
    if (ts.isOmittedExpression(element)) return;
    refuseRest(element, host);
    const raw = builder.emitIfElseValue(
      live,
      () => dynamicIndexRead(builder, array, position),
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

/** A rest element copies (object) or collects (array) what the others leave: not lowered yet. */
function refuseRest(element: ts.BindingElement, host: DynamicPatternHost): void {
  if (element.dotDotDotToken)
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: rest element in a dynamic binding pattern (${host.funcName})`,
    );
}
