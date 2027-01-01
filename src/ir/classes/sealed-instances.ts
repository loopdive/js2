// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The operations on instances of sealed constructors (`sealed-shapes.ts`), site by site: `new F(…)` allocates
 * F's struct, and a member access of an instance reads or writes its slot (`sealed-members.ts`). Outside these modules
 * an instance is a dynamic value and a field a number, a Boolean, a string or a dynamic value (`sealed-values.ts`).
 */
import { propertySlot } from "../../shared/contracts/property-slots.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { IDENTITY_SLOT } from "../core/sealed-header.js";
import { type IrClassFieldDescriptor, irDynamic } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { sealedStoreOperand } from "../dynamic/dynamic-member-keys.js";
import { namedKey } from "../dynamic/named-keys.js";
import { declarationBindingWritten } from "../bindings/const-binding-writes.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import type { LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { literalPrototype } from "../objects/literal-descriptors.js";
import type { GeneralConstructionSite } from "./general-constructions.js";
import { joinArrays, joinsLists } from "./proven-array-copies.js";
import { iteratedArray, provenElements } from "./proven-array-iteration.js";
import { type ArraySource, makeProvenArray } from "./proven-array-making.js";
import { lowerArrayTest } from "./proven-array-tests.js";
import { lowerArrayCall, ProvenArrayMember, readStringChoice } from "./proven-array-sites.js";
import { type TypedArrayStructs, typedArrayStructs } from "./proven-typed-arrays.js";
import { listReader, listTypedArray } from "./typed-array-lists.js";
import type { ElementsByIndex } from "../arrays/place-loops.js";
import { IndexedInstance } from "./indexed-instances.js";
import { type SealedAddendLowering, sealedAddendLowering } from "./sealed-addends.js";
import {
  passedStorage,
  runBody,
  type SealedBodies,
  type SealedCallLowering,
  sealedCallLowering,
} from "./sealed-calls.js";
import { lowerDefinitions } from "./sealed-definitions.js";
import type { SealedAccess, SealedView } from "./sealed-facts.js";
import { lowerStructView } from "./sealed-printing.js";
import { type SealedInstanceTestLowering, sealedInstanceTestLowering } from "./sealed-instance-tests.js";
import { hoistedVarStorage, joinStorage, localStorage, parameterStorage } from "./sealed-locals.js";
import { AbsentMember } from "./absent-members.js";
import { KeptMember } from "./kept-members.js";
import {
  kept,
  type MemberSite,
  MissingMember,
  NamedMembers,
  prototypeSlot,
  type SealedHomes,
  SealedMember,
} from "./sealed-members.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import { BOOLEAN, type SealedShape, type SealedShapes, type SealedSlot, type SlotStorage } from "./sealed-shapes.js";
import { emptyContent, instanceOf, intoContent, isInstance, newStruct } from "./sealed-values.js";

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
  /** (#10771) Whether F can be undefined or null, for which `run` is not to be used. */
  readonly mayBeNullish: boolean;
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

type AllocationSite = SealedShape & Pick<SealedConstructionSite, "prototypeHome" | "isTemporary">;
/** What slots hold from the start, by field. */
type Contents = ReadonlyMap<string, IrValueId>;
const NO_CONTENTS: Contents = new Map();

/**
 * A new object: for `new F(…)` the instance before the constructor's body runs on it, and `readPrototype` is the [[Get]]
 * of F.prototype; (#9433) for a literal its object, with the contents that it is `given`.
 */
export function allocateSealedInstance(
  builder: IrFunctionBuilder,
  site: AllocationSite,
  readPrototype: () => IrValueId,
  given: Contents = NO_CONTENTS,
): IrValueId {
  const { shape, slots, prototypeHome } = site;
  if (!prototypeHome) return firstInstance(builder, site, readPrototype(), given);
  if (![...slots].some(([key, { field }]) => field.isInherited && !given.has(key)))
    return firstInstance(builder, site, kept(builder, prototypeHome, readPrototype), given);
  const make = () => firstInstance(builder, { ...site, isTemporary: false }, readPrototype(), NO_CONTENTS);
  const isThere = (value: IrValueId) => builder.emitClassInstanceOf(value, shape);
  const model = instanceOf(builder, kept(builder, prototypeHome, make, isThere), shape);
  const own = new Map([...given].map(([key, content]) => [propertySlot(key), content]));
  const copied = ({ name, type }: IrClassFieldDescriptor) => own.get(name) ?? builder.emitClassGet(model, name, type);
  const [prototype, ...contents] = shape.fields.filter(({ name }) => name !== IDENTITY_SLOT).map(copied);
  return builder.emitBox(newStruct(builder, shape, prototype!, contents, site.isTemporary), irDynamic());
}

/** An instance with what it finds on `prototype`. */
function firstInstance(
  builder: IrFunctionBuilder,
  { shape, slots, isTemporary }: AllocationSite,
  prototype: IrValueId,
  given: Contents,
): IrValueId {
  const inherited = (key: string) => builder.emitDynMemberGet(prototype, namedKey(builder, key));
  const contents = [...slots].map(([key, slot]) => given.get(key) ?? initialContent(builder, slot, inherited));
  const made = newStruct(builder, shape, builder.emitCoerceToExternref(prototype), contents, isTemporary);
  return builder.emitBox(made, irDynamic());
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
  /** (#9690) To run behind the store of a plain assignment to `access`: a global that holds the property forgets it. */
  forget(access: ts.Node, builder: IrFunctionBuilder): void;
  /** (#10199) Whether `receiver` is a struct, where the call also reaches values with a built-in method. */
  isStructInCall(call: ts.CallExpression, builder: IrFunctionBuilder, receiver: IrValueId): IrValueId | undefined;
  /** (#9664) The `this` of a call of the console that prints structs. */
  structView(
    call: ts.CallExpression,
    host: LiftedFunctionHost & { readonly builder: IrFunctionBuilder },
  ): IrValueId | undefined;
  /** (#9115) A proven array or an immediate selection from its literal elements. */
  array(expr: ts.Expression, builder: IrFunctionBuilder, source: ArraySource): IrValueId | undefined;
  /** (#9848) The elements that the loop reads of `iterated`, where that is a proven array. */
  elementsInTurn(loop: ts.ForOfStatement, builder: IrFunctionBuilder, iterated: IrValueId): ElementsByIndex | undefined;
  /** (#9433) The object that the literal makes, where it is a struct. `lower` gives the value of a property. */
  literal(
    expr: ts.ObjectLiteralExpression,
    builder: IrFunctionBuilder,
    lower: (value: ts.Expression) => IrValueId,
  ): IrValueId | undefined;
  /** The primitive type that every value of `expr` has by the facts, also where the checker says `any`. */
  primitiveOf(expr: ts.Expression): Primitive | undefined;
  /** Whether every value of `expr` is a number, or a number or undefined where the program has arrays of them. */
  numericOf(expr: ts.Expression): "number" | "optional" | undefined;
  constantOf: SealedView["constantOf"];
  isInitialized: SealedView["isInitialized"];
  holdsOnlyNumbers: SealedView["holdsOnlyNumbers"];
  readonly callees: SealedView["callees"];
  /** Whether every value of `expr` is an int32, and none is -0. */
  isInt32(expr: ts.Expression): boolean;
  /**
   * Whether only the dynamic value fits a local that starts with a value of one proven type: it gets another type later,
   * or it is a string that is stored again, for which there is no slot. A missing element of a number vector is no other
   * type where the local only holds numbers.
   */
  changesType(local: ts.VariableDeclaration): boolean;
  /** What the slot of a reassigned local holds, where the facts give all its values one type (`sealed-locals.ts`). */
  localStorage(local: ts.VariableDeclaration | ts.BindingElement): SlotStorage | undefined;
  /** What a parameter of a body for direct calls holds, once its default is taken. */
  storageAfterDefault(parameter: ts.ParameterDeclaration): SlotStorage;
  /** The same for the value of `? :`, `&&`, `||` or `??`. */
  joinStorage(expr: ts.Expression): SlotStorage | undefined;
  /** (#9115) The same of a parameter, and of a `var` that the entry of the function binds. */
  parameterStorage(parameter: ts.ParameterDeclaration): SlotStorage | undefined;
  hoistedVarStorage(
    name: string,
    body: ts.Block,
    place: "cell" | "slot",
    checker: ts.TypeChecker,
  ): SlotStorage | undefined;
  /** The constructor's shape where a `new` with this callee makes an instance of a sealed constructor. */
  construction(callee: ts.Expression): SealedConstructionSite | undefined;
  generalConstruction(expr: ts.NewExpression): GeneralConstructionSite | undefined;
  readonly instanceTest: SealedInstanceTestLowering;
  /** (#10028) */
  readonly typedArrays: TypedArrayStructs;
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
  /** Whether the console asks for a view of the structs that it prints. */
  showsStructs: boolean,
  /** (#11011) Every value of the local is a number. Its uses cannot tell a missing element of a number vector from NaN. */
  onlyHoldsNumbers: (local: ts.VariableDeclaration) => boolean,
): SealedSites {
  const { accesses, choices, constructions, arrays } = facts;
  const memberOf = (access: SealedAccess) => new SealedMember(access, shapes, homes, bodies);
  const lowerCall = sealedCallLowering(facts.calls, shapes, bodies, (access, builder, receiver) =>
    memberOf(accesses.get(access)!).present().read(builder, receiver),
  );
  /** Whether the read runs no code. */
  const isSlotRead = (node: ts.Node): boolean => {
    const { hasOtherReceivers = true, getters } = accesses.get(node) ?? {};
    return !hasOtherReceivers && getters?.size === 0;
  };
  const member = (node: ts.Node): MemberSite | undefined => {
    const access = accesses.get(node);
    if (access) return memberOf(access);
    const each = choices.get(node);
    if (each)
      return new NamedMembers(new Map([...each].map(([name, choice]) => [name, memberOf(choice)])), shapes.header);
    if (isPrivateAccess(node) && facts.isFixed(node.name)) return new MissingMember(node.name.text);
    const array = arrays.accesses.get(node);
    if (array) return new ProvenArrayMember(node, array, shapes, isSlotRead);
    const indexed = facts.indexed.get(node);
    if (indexed) {
      const fields = indexed.named.map((each) => [each.key, memberOf(each)] as const);
      return new IndexedInstance(shapes.header, new Map(fields), indexed.isAny);
    }
    const absent = facts.absentReads.get(node);
    if (absent !== undefined) return new AbsentMember(absent);
    const property = facts.keptReads.get(node);
    const home = property && homes.property(property);
    return home && new KeptMember(property.key, home);
  };
  return {
    call: (call, builder, source) =>
      lowerDefinitions(facts.definitions.get(call), builder, shapes, member, source) ??
      lowerCall(call, builder, source) ??
      lowerArrayCall(call, builder, arrays, shapes, source) ??
      lowerArrayTest(call, builder, arrays, source) ??
      listTypedArray(call, builder, arrays, shapes, source),
    addend: sealedAddendLowering(facts.addends, shapes, bodies),
    instanceTest: sealedInstanceTestLowering(facts.instanceTests, shapes),
    typedArrays: typedArrayStructs(shapes, listReader(arrays, shapes)),
    member,
    forget(access, builder) {
      const home = homes.stored(access);
      if (home) KeptMember.forget(builder, home);
    },
    isStructInCall: (call, builder, receiver) =>
      facts.mixedCalls.has(call) ? isInstance(builder, receiver, shapes.header) : undefined,
    structView(call, host) {
      const print = showsStructs ? facts.prints.get(call) : undefined;
      return print && lowerStructView(print, host, shapes);
    },
    array(expr, builder, source) {
      if (ts.isElementAccessExpression(expr)) return readStringChoice(expr, builder, facts, source);
      const array = arrays.madeAt(expr);
      if (!array) return undefined;
      return joinsLists(expr)
        ? joinArrays(builder, expr, array, arrays, shapes, source)
        : makeProvenArray(builder, expr, array, shapes, source);
    },
    elementsInTurn(loop, builder, iterated) {
      const array = arrays.iterated(loop.expression);
      return array && provenElements(builder, iteratedArray(builder, iterated, array, shapes));
    },
    literal(expr, builder, lower) {
      const maker = facts.literals.get(expr);
      if (!maker) return undefined;
      const shape = shapes.of.get(maker)!;
      const values = (expr.properties as ts.NodeArray<ts.PropertyAssignment | ts.ShorthandPropertyAssignment>).map(
        (property) => {
          const { text } = property.name as ts.Identifier | ts.StringLiteral;
          return [text, lower(ts.isPropertyAssignment(property) ? property.initializer : property.name)] as const;
        },
      );
      const given = new Map(
        values.map(([key, value]) => [key, intoContent(builder, value, shape.slots.get(key)!.storage)]),
      );
      const site = { ...shape, prototypeHome: homes.prototype(maker), isTemporary: false };
      return allocateSealedInstance(builder, site, () => literalPrototype(builder), given);
    },
    constantOf: facts.constantOf,
    isInitialized: facts.isInitialized,
    holdsOnlyNumbers: facts.holdsOnlyNumbers,
    callees: facts.callees,
    numericOf(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      if (kind !== "int32" && kind !== "number") return undefined;
      if (nullable === "never") return "number";
      return nullable === "undefined" ? "optional" : undefined;
    },
    primitiveOf: (expr) => primitiveOf(facts.typeOf(expr)),
    isInt32(expr) {
      const { kind, nullable } = facts.typeOf(expr);
      return kind === "int32" && nullable === "never";
    },
    changesType(local) {
      if (onlyHoldsNumbers(local)) return false;
      const first = local.initializer && primitiveOf(facts.typeOf(local.initializer));
      if (first === "string") return declarationBindingWritten(local);
      return first !== undefined && first !== primitiveOf(facts.typeOfLocal(local));
    },
    localStorage(local) {
      const storage = localStorage(local, facts, shapes);
      // Only the slot that also holds `undefined` is given up: an int32 slot stays one.
      const isNumber = storage?.kind === "optional-f64" && ts.isVariableDeclaration(local) && onlyHoldsNumbers(local);
      return isNumber ? undefined : storage;
    },
    storageAfterDefault: (parameter) => passedStorage(facts.typeOfLocal(parameter), shapes),
    joinStorage: (expr) => joinStorage(expr, facts, shapes),
    parameterStorage: (parameter) => (arrays.exist ? parameterStorage(parameter, facts, shapes) : undefined),
    hoistedVarStorage: (name, body, place, checker) =>
      arrays.exist ? hoistedVarStorage(name, body, place, checker, facts, shapes) : undefined,
    construction(callee) {
      const known = constructions.get(callee);
      if (!known) return undefined;
      const { maker, callable, ...rest } = known;
      const body = callable && bodies.get(callable)!;
      const run: SealedConstructionSite["run"] =
        body && ((builder, instance, given) => runBody(builder, body, instance, given));
      const prototypeHome = homes.prototype(maker);
      return { ...shapes.of.get(maker)!, prototypeHome, run, ...rest };
    },
    generalConstruction(node) {
      const callable = facts.generalConstructions.get(node);
      const prototypeHome = callable && homes.prototype(callable.fn);
      return prototypeHome && { body: bodies.get(callable)!, prototypeHome };
    },
  };
}
