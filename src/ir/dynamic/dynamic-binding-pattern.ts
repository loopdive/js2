// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7928) A binding pattern over a dynamic value on the Prepared path (§8.6.2 BindingInitialization, §14.3.3):
// nested object and array patterns, element defaults and computed keys, read by ordinary [[Get]]s. An array pattern
// runs as the realm array's default iterator runs it (the precondition the dynamic for-of uses, `IR_DYN_FOR_OF_ARRAY`):
// each step reads the length, then the index, in pattern order; (#8109) in a program that may iterate by the protocol
// it runs the iteration's steps (`dynamic-iteration.ts`), which close the iterator. (#8113) An assignment pattern
// (§13.15.5) runs the same walk over its own shape (`destructuring-pattern-shape.ts`). from-ast owns the leaves'
// references and stores and the lowering of an initializer or a computed key.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_DYN_FOR_OF_ARRAY, IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import { ts } from "../../ts-api.js";
import type { BindingLeaf } from "../bindings/binding-pattern-plan.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { emitCopyDataProperties } from "../objects/copy-data-properties.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { createLiteralObject } from "../objects/literal-descriptors.js";
import {
  type AssignmentPattern,
  assignmentPatternShape,
  bindingPatternShape,
  type PatternElement,
  type PatternShape,
  type PatternTarget,
} from "../bindings/destructuring-pattern-shape.js";
import { iterateDynamic } from "./dynamic-iteration.js";
import { dynamicIndexRead } from "./dynamic-member-keys.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { lowerDynamicDefault } from "../functions/parameter-entry-bindings.js";
import { ARRAY_LITERAL_HELPER, EVALUATED_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIfNullish } from "../realm/throw-type-error.js";

const F64 = irVal({ kind: "f64" });

export interface DynamicPatternHost<Leaf> {
  readonly builder: IrFunctionBuilder;
  /** A default or a computed key, as a dynamic value. */
  lowerDynamic(expression: ts.Expression): IrValueId;
  /**
   * (#8113) Evaluate `leaf`'s reference before its value is read (§13.15.5.5-6: an assignment target's receiver and
   * key; a binding's is empty); the answer stores the value there, as its declaration binds or as PutValue writes.
   */
  reference(leaf: Leaf): (value: IrValueId) => void;
  readonly funcName: string;
  /** (#8109) An array pattern iterates by the protocol (`iteratesByProtocol`), else as a realm array. */
  readonly iteratesByProtocol: boolean;
}

/** A caught value may be any iterable. Array patterns need its actual iterator. */
export function supportsCatchPattern(name: ts.BindingName, resolver?: { iteratesByProtocol?(): boolean }): boolean {
  if (resolver?.iteratesByProtocol?.()) return true;
  return (
    ts.isObjectBindingPattern(name) &&
    name.elements.every((element) => ts.isIdentifier(element.name) || supportsCatchPattern(element.name))
  );
}

/** Bind every leaf of `pattern` from the dynamic `source`, in pattern order. */
export function lowerDynamicBindingPattern(
  pattern: ts.BindingPattern,
  source: IrValueId,
  host: DynamicPatternHost<BindingLeaf>,
): void {
  lowerPattern(pattern, source, { shape: bindingPatternShape, host });
}

/** (#8113) Assign every target of `pattern` from the dynamic `source`, in pattern order (§13.15.5.2). */
export function lowerDynamicAssignmentPattern(
  pattern: AssignmentPattern,
  source: IrValueId,
  host: DynamicPatternHost<ts.Expression>,
): void {
  lowerPattern(pattern, source, { shape: assignmentPatternShape, host });
}

/** One syntax's walk: how a pattern reads as a shape, and how its leaves store. */
interface PatternWalk<Pattern, Leaf> {
  readonly shape: (pattern: Pattern) => PatternShape<Pattern, Leaf>;
  readonly host: DynamicPatternHost<Leaf>;
}

function lowerPattern<Pattern, Leaf>(pattern: Pattern, source: IrValueId, walk: PatternWalk<Pattern, Leaf>): void {
  const { builder } = walk.host;
  const shape = walk.shape(pattern);
  if (shape.kind === "object") {
    // §14.3.3.1: RequireObjectCoercible before the first property is read, also for an empty pattern.
    emitThrowTypeErrorIfNullish(builder, source, "Cannot destructure 'null' or 'undefined'", REALM_TYPE_ERROR);
    const keys = shape.properties.map((property) => {
      const key = propertyKey(property.key, walk.host);
      lowerTarget(property, () => builder.emitDynMemberGet(source, key), walk);
      return key;
    });
    lowerRest(shape.rest, () => objectRest(source, keys, walk.host), walk);
    return;
  }
  if (walk.host.iteratesByProtocol) {
    iterateDynamic(builder, source, (iteration) => lowerArrayElements(shape, iteration, walk));
    return;
  }
  const array = builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [source], irDynamic())!;
  const done = builder.declareSlot("__pattern_done", { kind: "i32" });
  builder.emitSlotWrite(done, builder.emitConst({ kind: "bool", value: false }, irBool()));
  lowerArrayElements(
    shape,
    {
      step: (at) => arrayIteratorStep(array, done, at(), builder),
      value: (at) => dynamicIndexRead(builder, array, at()),
    },
    walk,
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

/** Store the elements of an array pattern from `steps`, in pattern order: an elision steps, a rest takes the rest. */
function lowerArrayElements<Pattern, Leaf>(
  shape: Extract<PatternShape<Pattern, Leaf>, { kind: "array" }>,
  steps: PatternSteps,
  walk: PatternWalk<Pattern, Leaf>,
): void {
  const { builder } = walk.host;
  shape.elements.forEach((element, index) => {
    let position: IrValueId | undefined;
    const at = () => (position ??= builder.emitConst({ kind: "f64", value: index }, F64));
    if (element === undefined) {
      steps.step(at);
      return;
    }
    lowerTarget(
      element,
      () =>
        builder.emitIfElseValue(
          steps.step(at),
          () => steps.value(at),
          () => builder.emitDynUndefined(),
          irDynamic(),
        ),
      walk,
    );
  });
  lowerRest(shape.rest, () => arrayRest(steps, shape.elements.length, builder), walk);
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
    // Keep the index string and its conversion in one generator helper. Only the
    // external reference needs to survive the iterator value read.
    const keyRef = builder.emitCoerceToExternref(key);
    const value = steps.value(position);
    emitDefineDataProperty(
      builder,
      builder.emitCoerceToExternref(rest),
      keyRef,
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

/** A pattern's rest element, where it has one: its target stores what `read` collects. */
function lowerRest<Pattern, Leaf>(
  rest: PatternTarget<Pattern, Leaf> | undefined,
  read: () => IrValueId,
  walk: PatternWalk<Pattern, Leaf>,
): void {
  if (rest) lowerTarget({ target: rest, initializer: undefined }, read, walk);
}

/**
 * One element, in the order §13.15.5.5 runs an AssignmentElement and §14.3.3.3 a BindingElement: the leaf's reference,
 * then the value `read` yields, its default where it is undefined, then the store or the nested pattern.
 */
function lowerTarget<Pattern, Leaf>(
  element: PatternElement<Pattern, Leaf>,
  read: () => IrValueId,
  walk: PatternWalk<Pattern, Leaf>,
): void {
  const { target, initializer } = element;
  const store =
    "leaf" in target
      ? walk.host.reference(target.leaf)
      : (value: IrValueId) => lowerPattern(target.pattern, value, walk);
  const raw = read();
  store(initializer ? lowerDynamicDefault(walk.host.builder, raw, () => walk.host.lowerDynamic(initializer)) : raw);
}

/**
 * The key an object-pattern element reads: its literal name, or its computed key as evaluated (§13.2.5.5
 * ComputedPropertyName runs ToPropertyKey there, before the element's target: `EVALUATED_KEY_HELPER`).
 */
function propertyKey(name: ts.PropertyName, host: DynamicPatternHost<unknown>): IrValueId {
  if (ts.isComputedPropertyName(name)) {
    const value = host.lowerDynamic(name.expression);
    const type = host.builder.typeOf(value);
    // A value its type proves a primitive (a literal) has no conversion to run, and stays a constant to its reader.
    const primitive =
      type.kind === "dynamic" &&
      type.tag !== undefined &&
      type.tag !== JS_TAG_IDS.Object &&
      type.tag !== JS_TAG_IDS.Function;
    return primitive ? value : host.builder.emitCall(irRuntimeFuncRef(EVALUATED_KEY_HELPER), [value], irDynamic())!;
  }
  if (!ts.isIdentifier(name) && !ts.isStringLiteral(name) && !ts.isNumericLiteral(name))
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: object pattern key kind ${ts.SyntaxKind[name.kind]} (${host.funcName})`,
    );
  const text = ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text;
  return host.builder.emitBox(host.builder.emitStringConst(text), irDynamic(JS_TAG_IDS.String));
}

/**
 * A rest element (§14.3.3.2 RestBindingInitialization, §13.15.5.4): a new ordinary object of the source's own
 * enumerable properties, without those the pattern read before it (`keys`).
 */
function objectRest(
  source: IrValueId,
  keys: readonly IrValueId[],
  { builder }: DynamicPatternHost<unknown>,
): IrValueId {
  const rest = createLiteralObject(builder);
  emitCopyDataProperties(builder, rest, source, keys);
  return builder.emitBox(rest, irDynamic());
}
