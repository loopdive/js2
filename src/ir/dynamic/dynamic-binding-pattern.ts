// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7928) A binding pattern over a dynamic value on the Prepared path (§8.6.2 BindingInitialization, §14.3.3):
// nested object and array patterns, element defaults and computed keys, read by ordinary [[Get]]s. An array pattern
// runs as the realm array's default iterator runs it (the precondition the dynamic for-of uses, `IR_DYN_FOR_OF_ARRAY`):
// each step reads the length, then the index, in pattern order; (#8109) in a program that may iterate by the protocol
// it runs the iteration's steps (`dynamic-iteration.ts`), which close the iterator. (#8113) An assignment pattern
// (§13.15.5) runs the same walk over its own shape (`destructuring-pattern-shape.ts`). from-ast owns the leaves'
// references and stores and the lowering of an initializer or a computed key.
import { arrayRest, type IterationSteps } from "./iteration-array.js";
import { IR_DYN_FOR_OF_ARRAY, IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import { ts } from "../../ts-api.js";
import type { BindingLeaf } from "../bindings/binding-pattern-plan.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { ScopeBinding } from "../from-ast.js";
import type { IrFromAstResolver } from "../ast-lowering-plans.js";
import { emitCopyDataProperties } from "../objects/copy-data-properties.js";
import { createLiteralObject } from "../objects/literal-descriptors.js";
import type { AssignmentPattern } from "../bindings/assignment-patterns.js";
import {
  assignmentPatternShape,
  bindingPatternShape,
  type PatternElement,
  type PatternShape,
  type PatternTarget,
} from "../bindings/destructuring-pattern-shape.js";
import { iterateDynamic } from "./dynamic-iteration.js";
import { dynamicIndexRead } from "./dynamic-member-keys.js";
import { guardedKey } from "./guarded-keys.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { phase1PropertyName } from "../../shared/property-key-fold.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { declareDynamicSlot, type SlotContext } from "../functions/closure-captures.js";
import { lowerDynamicDefault } from "../functions/parameter-entry-bindings.js";
import { EVALUATED_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIfNullish } from "../realm/throw-type-error.js";

const F64 = irVal({ kind: "f64" });

export interface DynamicPatternHost<Leaf> extends SlotContext {
  /** The names in scope, and the kind of the function whose body the pattern runs in ({@link boundPastIteration}). */
  readonly scope: Map<string, ScopeBinding>;
  readonly funcKind: "regular" | "generator" | "async";
  /** A default or a computed key, as a dynamic value. */
  lowerDynamic(expression: ts.Expression): IrValueId;
  /**
   * (#8113) Evaluate `leaf`'s reference before its value is read (§13.15.5.5-6: an assignment target's receiver and
   * key; a binding's is empty); the answer stores the value there, as its declaration binds or as PutValue writes.
   */
  reference(leaf: Leaf): (value: IrValueId) => void;
  /** (#8109) An array pattern iterates by the protocol (`iteratesByProtocol`), else as a realm array. */
  readonly iteratesByProtocol: boolean;
  readonly resolver?: Pick<IrFromAstResolver, "spelledKeys" | "sealedSites">;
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
    const keys: IrValueId[] = [];
    for (const property of shape.properties) {
      // (#9495) Nothing that a rest copies is a struct, so a rest never asks for this key.
      const slot = walk.host.resolver?.sealedSites?.member(property.key.parent);
      if (slot) {
        lowerTarget(property, () => slot.readDynamic(builder, source), walk);
        continue;
      }
      const key = propertyKey(property.key, walk.host);
      lowerTarget(property, () => builder.emitDynMemberGet(source, key), walk);
      keys.push(key);
    }
    lowerRest(shape.rest, () => objectRest(source, keys, walk.host), walk);
    return;
  }
  if (readsProvenArray(shape, source, walk)) return;
  if (walk.host.iteratesByProtocol) {
    boundPastIteration(walk.host, (bindsNames) =>
      iterateDynamic(builder, source, (iteration) => bindsNames(() => lowerArrayElements(shape, iteration, walk))),
    );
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
 * (#9528) Whether the elements were read and stored as those of an array whose uses are all known, by their indexes. No
 * code runs between them, and the first read throws for null and undefined.
 */
function readsProvenArray<Pattern, Leaf>(
  { elements }: Extract<PatternShape<Pattern, Leaf>, { kind: "array" }>,
  source: IrValueId,
  walk: PatternWalk<Pattern, Leaf>,
): boolean {
  const { builder, resolver } = walk.host;
  const reads = elements.flatMap((element, index) => {
    const part = element && "leaf" in element.target ? (element.target.leaf as ts.Node) : undefined;
    const site = part && ts.isBindingElement(part) ? resolver?.sealedSites?.member(part) : undefined;
    return element && site ? [{ element, index, site }] : [];
  });
  for (const { element, index, site } of reads) {
    const key = () => builder.emitConst({ kind: "f64", value: index }, F64);
    lowerTarget(element, () => site.readDynamic(builder, source, key()), walk);
  }
  return reads.length > 0;
}

/**
 * (#8671) Run `iterate`, whose `bindsNames` step binds names, so that in a generator body their values dominate what
 * follows. They bind inside the iteration's `try`, whose `finally` joins the ways out of it, in the body's state graph
 * also those that never bound them. A slot crosses that join, and after it the name is a local again, the slot's read.
 * A name with a slot of its own (a reassigned `let`) needs none.
 */
function boundPastIteration(
  host: DynamicPatternHost<unknown>,
  iterate: (bindsNames: (bind: () => void) => void) => void,
): void {
  if (host.funcKind !== "generator") {
    iterate((bind) => bind());
    return;
  }
  const { builder, scope } = host;
  const crossing: { name: string; binding: Extract<ScopeBinding, { kind: "local" }>; slotIndex: number }[] = [];
  iterate((bind) => {
    const outer = new Map(scope);
    bind();
    for (const [name, binding] of scope) {
      if (binding === outer.get(name) || binding.kind !== "local") continue;
      const { slotIndex } = declareDynamicSlot(name, undefined, host);
      builder.emitSlotWrite(slotIndex, binding.value);
      crossing.push({ name, binding, slotIndex });
    }
  });
  for (const { name, binding, slotIndex } of crossing)
    scope.set(name, { ...binding, value: builder.emitSlotReadAs(slotIndex, binding.type) });
}

/** Store the elements of an array pattern from `steps`, in pattern order: an elision steps, a rest takes the rest. */
function lowerArrayElements<Pattern, Leaf>(
  shape: Extract<PatternShape<Pattern, Leaf>, { kind: "array" }>,
  steps: IterationSteps,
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
    const value = guardedKey(name.expression, host.lowerDynamic(name.expression), host);
    const type = host.builder.typeOf(value);
    // A value its type proves a primitive (a literal) has no conversion to run, and stays a constant to its reader.
    const primitive =
      type.kind === "dynamic" &&
      type.tag !== undefined &&
      type.tag !== JS_TAG_IDS.Object &&
      type.tag !== JS_TAG_IDS.Function;
    return primitive ? value : host.builder.emitCall(irRuntimeFuncRef(EVALUATED_KEY_HELPER), [value], irDynamic())!;
  }
  const text = phase1PropertyName(name);
  if (text === null)
    demoteToLegacy(
      "destructuring-param-complex",
      `ir/from-ast: object pattern key kind ${ts.SyntaxKind[name.kind]} (${host.funcName})`,
    );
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
