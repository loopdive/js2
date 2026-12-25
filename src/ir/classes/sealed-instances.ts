// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The operations on instances of sealed constructors (`sealed-shapes.ts`), site by site: `new F(…)` allocates
 * F's struct, and a member access of an instance reads or writes its slot (`sealed-members.ts`). Outside these modules
 * an instance is a dynamic value and a field a number, a Boolean, a string or a dynamic value (`sealed-values.ts`).
 */
import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { sealedStoreOperand } from "../dynamic/dynamic-member-keys.js";
import { declarationBindingWritten } from "../bindings/const-binding-writes.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { type ArraySource, lowerArrayCall, makeProvenArray, ProvenArrayMember } from "./proven-array-sites.js";
import { type SealedAddendLowering, sealedAddendLowering } from "./sealed-addends.js";
import {
  passedStorage,
  runBody,
  type SealedBodies,
  type SealedCallLowering,
  sealedCallLowering,
} from "./sealed-calls.js";
import type { SealedView } from "./sealed-facts.js";
import { hoistedVarStorage, localStorage, parameterStorage } from "./sealed-locals.js";
import {
  kept,
  type MemberSite,
  MissingMember,
  namedKey,
  prototypeSlot,
  type SealedHomes,
  SealedMember,
} from "./sealed-members.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import { BOOLEAN, type SealedShape, type SealedShapes, type SealedSlot, type SlotStorage } from "./sealed-shapes.js";
import { emptyContent, instanceOf, intoContent, isInstance } from "./sealed-values.js";

/** What a slot holds before the constructor's body runs. Only a slot that can be read before its store has a say. */
function initialContent(
  builder: IrFunctionBuilder,
  { field, storage }: SealedSlot,
  readPrototype: (key: string) => IrValueId,
): IrValueId {
  return field.isInherited ? intoContent(builder, readPrototype(field.name), storage) : emptyContent(builder, storage);
}

/**
 * What `new F(…)` needs: F's shape and, where F has one `prototype` for good, its global. Where instances start with
 * values of the prototype, the global holds an instance that none of the program's code gets, for the others to copy:
 * a sealed layout has no field whose value on the prototype changes after the first instance (`sealed-layouts.ts`).
 */
export interface SealedConstructionSite extends SealedShape {
  readonly prototypeHome?: IrGlobalRef;
  /** Runs F's code on the instance, where a direct call can. */
  readonly run?: (builder: IrFunctionBuilder, instance: IrValueId, given: readonly IrValueId[]) => IrValueId;
  /** With `run`: whether F itself is needed only for its `prototype`. */
  readonly isSteady: boolean;
  readonly mayReturnInstance: boolean;
  readonly isTemporary: boolean;
}

/** What `new` gives: `instance`, unless the constructor's `result` is another one. */
export const constructedBy = (
  builder: IrFunctionBuilder,
  { shape, mayReturnInstance }: SealedConstructionSite,
  instance: IrValueId,
  result: IrValueId,
): IrValueId =>
  mayReturnInstance
    ? builder.emitIfElseValue(
        isInstance(builder, result, shape),
        () => result,
        () => instance,
        irDynamic(),
      )
    : instance;

/** `new F(…)`: the instance before the constructor's body runs on it. `readPrototype` is the [[Get]] of F.prototype. */
export function allocateSealedInstance(
  builder: IrFunctionBuilder,
  site: SealedConstructionSite,
  readPrototype: () => IrValueId,
): IrValueId {
  const { shape, slots, prototypeHome } = site;
  if (!prototypeHome) return firstInstance(builder, site, readPrototype());
  if (![...slots.values()].some(({ field }) => field.isInherited))
    return firstInstance(builder, site, kept(builder, prototypeHome, readPrototype));
  const make = () => firstInstance(builder, { ...site, isTemporary: false }, readPrototype());
  const isThere = (value: IrValueId) => builder.emitClassInstanceOf(value, shape);
  const model = instanceOf(builder, kept(builder, prototypeHome, make, isThere), shape);
  const contents = shape.fields.map(({ name, type }) => builder.emitClassGet(model, name, type));
  return builder.emitBox(builder.emitClassNew(shape, contents, site.isTemporary), irDynamic());
}

/** An instance with what it finds on `prototype`. */
function firstInstance(
  builder: IrFunctionBuilder,
  { shape, slots, isTemporary }: SealedConstructionSite,
  prototype: IrValueId,
): IrValueId {
  const inherited = (key: string) => builder.emitDynMemberGet(prototype, namedKey(builder, key));
  const contents = [...slots.values()].map((slot) => initialContent(builder, slot, inherited));
  return builder.emitBox(
    builder.emitClassNew(shape, [builder.emitCoerceToExternref(prototype), ...contents], isTemporary),
    irDynamic(),
  );
}

/** (#9530) Gives the fields of a class their first values on the object `readThis` gives. */
export function storeFields(
  builder: IrFunctionBuilder,
  fields: readonly ts.PropertyDeclaration[],
  sites: Pick<SealedSites, "member">,
  readThis: () => IrValueId,
  source: {
    lower(initializer: ts.Expression): IrValueId;
    box(value: IrValueId, initializer: ts.Expression): IrValueId;
  },
): void {
  for (const field of fields) {
    const { initializer } = field;
    const value = initializer ? source.lower(initializer) : builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    const operand = sealedStoreOperand(builder, value, () => (initializer ? source.box(value, initializer) : value));
    sites.member(field)!.write(builder, readThis(), operand, false);
  }
}

/** What the lowering of one source asks about its sites. */
export interface SealedSites {
  readonly call: SealedCallLowering;
  readonly addend: SealedAddendLowering;
  member(access: ts.Node): MemberSite | undefined;
  /** (#9115) The array that `expr` makes, where it is a proven one. */
  array(expr: ts.Expression, builder: IrFunctionBuilder, source: ArraySource): IrValueId | undefined;
  /** The primitive type that every value of `expr` has by the facts, also where the checker says `any`. */
  primitiveOf(expr: ts.Expression): Primitive | undefined;
  /** Whether every value of `expr` is a number, or a number or undefined where the program has arrays of them. */
  numericOf(expr: ts.Expression): "number" | "optional" | undefined;
  constantOf: SealedView["constantOf"];
  isInitialized: SealedView["isInitialized"];
  /** Whether every value of `expr` is an int32, and none is -0. */
  isInt32(expr: ts.Expression): boolean;
  /**
   * Whether only the dynamic value fits a local that starts with a value of one proven type: it gets another type later,
   * or it is a string that is stored again, for which there is no slot.
   */
  changesType(local: ts.VariableDeclaration): boolean;
  /** What the slot of a reassigned local holds, where the facts give all its values one type (`sealed-locals.ts`). */
  localStorage(local: ts.VariableDeclaration | ts.BindingElement): SlotStorage | undefined;
  /** What a parameter of a body for direct calls holds, once its default is taken. */
  storageAfterDefault(parameter: ts.ParameterDeclaration): SlotStorage;
  /** (#9115) The same of a parameter, and of a `var` that the entry of the function binds. */
  parameterStorage(parameter: ts.ParameterDeclaration): SlotStorage | undefined;
  hoistedVarStorage(
    name: string,
    body: ts.Block,
    place: "cell" | "slot",
    checker: ts.TypeChecker,
  ): SlotStorage | undefined;
  /** The constructor's shape where `expr` makes an instance of a sealed constructor. */
  construction(expr: ts.NewExpression): SealedConstructionSite | undefined;
  /**
   * `value instanceof target` in a program with sealed instances. The generic walk knows the prototypes from the first
   * one on, so an instance's is compared here, after the walk that also refuses a `target` that is no constructor.
   */
  isInstanceOf(
    builder: IrFunctionBuilder,
    value: IrValueId,
    target: IrValueId,
    readPrototype: () => IrValueId,
  ): IrValueId;
}

type Primitive = "number" | "boolean" | "string";

const primitiveOf = ({ kind, nullable }: FieldType): Primitive | undefined => {
  if (nullable !== "never" || kind === "dynamic" || kind === "instance" || kind === "array") return undefined;
  return kind === "int32" ? "number" : kind;
};

export function sealedSites(
  facts: SealedView,
  shapes: SealedShapes,
  homes: SealedHomes,
  bodies: SealedBodies,
): SealedSites {
  const { accesses, constructions, arrays } = facts;
  const lowerCall = sealedCallLowering(facts.calls, shapes, bodies);
  return {
    call: (call, builder, source) =>
      lowerCall(call, builder, source) ?? lowerArrayCall(call, builder, arrays, shapes, source),
    addend: sealedAddendLowering(facts.addends, shapes, bodies),
    member(node) {
      const access = accesses.get(node);
      if (access) return new SealedMember(access, shapes, homes, bodies);
      if (isPrivateAccess(node) && facts.isFixed(node.name)) return new MissingMember(node.name.text);
      const array = arrays.accesses.get(node);
      return array && new ProvenArrayMember(node, array, shapes);
    },
    array(expr, builder, source) {
      const array = arrays.madeAt(expr);
      return array && makeProvenArray(builder, expr, array, shapes, source);
    },
    constantOf: facts.constantOf,
    isInitialized: facts.isInitialized,
    numericOf(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      if (kind !== "int32" && kind !== "number") return undefined;
      if (nullable === "never") return "number";
      return nullable === "undefined" && arrays.exist ? "optional" : undefined;
    },
    primitiveOf: (expr) => primitiveOf(facts.typeOf(expr)),
    isInt32(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      return kind === "int32" && nullable === "never";
    },
    changesType(local) {
      const first = local.initializer && primitiveOf(facts.typeOf(local.initializer));
      if (first === "string") return declarationBindingWritten(local);
      return first !== undefined && first !== primitiveOf(facts.typeOfLocal(local));
    },
    localStorage: (local) => localStorage(local, facts, shapes),
    storageAfterDefault: (parameter) => passedStorage(facts.typeOfLocal(parameter), shapes),
    parameterStorage: (parameter) => (arrays.exist ? parameterStorage(parameter, facts, shapes) : undefined),
    hoistedVarStorage: (name, body, place, checker) =>
      arrays.exist ? hoistedVarStorage(name, body, place, checker, facts, shapes) : undefined,
    construction(node) {
      const known = constructions.get(node);
      if (!known) return undefined;
      const { maker, callable, ...rest } = known;
      const body = callable && bodies.get(callable)!;
      const run: SealedConstructionSite["run"] =
        body && ((builder, instance, given) => runBody(builder, body, instance, given));
      const prototypeHome = homes.prototype(maker);
      return { ...shapes.of.get(maker)!, prototypeHome, run, ...rest };
    },
    isInstanceOf(builder, value, target, readPrototype) {
      const { header } = shapes;
      const generic = (operand: IrValueId) => builder.emitDynInstanceOf(operand, target);
      const ofInstance = (): IrValueId => {
        const prototype = prototypeSlot(builder, value, header);
        const inherits = generic(prototype);
        return builder.emitIfElseValue(
          inherits,
          () => inherits,
          () => builder.emitDynEq(prototype, readPrototype(), { loose: false, negate: false }),
          builder.typeOf(inherits),
        );
      };
      const isInstance = builder.emitClassInstanceOf(value, header);
      return builder.emitIfElseValue(isInstance, ofInstance, () => generic(value), BOOLEAN);
    },
  };
}
