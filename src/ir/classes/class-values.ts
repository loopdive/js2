// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) A class as a value on the Prepared path: ClassDefinitionEvaluation (§15.7.14), with (#8159) the computed keys,
 * (#8167) the heritage and (#8336) the static fields it evaluates. Select keeps the rest out
 * (`prepared-class-refusals.ts`): code of a definition no lowering takes, and members and uses the path does not have.
 *
 * The class is a function object with an ordinary prototype, not the ordinary pipeline's class struct (`IrClassShape`,
 * `_new` / `_init`): its constructor is the function object of the class (`emitSourceCallableObject`, the class kind
 * of `emitFunctionObjectInit`: a non-writable `prototype`) over its constructor's code, and each method or (#7961)
 * accessor is one over its own, defined on that prototype or, when static, on the constructor (§15.4.5
 * MethodDefinitionEvaluation). A member's code has the all-dynamic contract ({@link classMemberContract}), since only
 * its function object's trampoline calls it, under the receiver (`this`) the dispatcher installed.
 *
 * (#8329) That code is a unit of the inventory for a top-level class declaration alone, whose bindings are all module
 * globals. Any other class's is a closure of the code that evaluates the definition (`ClassValueHost.memberClosure`),
 * so a member reads the bindings around its class as a function expression does, and each evaluation of the
 * definition makes its own. The class's name (§15.7.14 steps 2–4) is then a binding its members capture, initialized
 * last.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { propertyKeyFunctionName } from "../../shared/named-evaluation.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrDirectCallSignature } from "../ast-lowering-plans.js";
import type { IrFromAstResolver } from "../from-ast.js";
import type { ModuleInitResolver } from "../modules/module-init-chunk-lowering.js";
import { endTdz } from "../realm/throw-reference-error.js";
import { newTargetContract } from "../functions/this-binding.js";
import type { CaptureCellContext, LaneContext } from "../functions/closure-captures.js";
import { bindUninitialized, initializeCell, initializeEntryLexical } from "../functions/entry-lexical-cells.js";
import { keepsInnerName, namesItselfEarly } from "./class-binding-reads.js";
import { isClassFrameMethod } from "../async/generator-selection.js";
import { functionObjectContract } from "../functions/arguments-object.js";
import {
  emitSourceCallableObject,
  type FunctionValueHost,
  type SourceCallableCaptures,
  type SourceCallableUnit,
} from "../functions/function-declaration-values.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/function-object-lowering.js";
import { type IrClosureSignature, type IrType, type IrValueId } from "../nodes.js";
import type { DynamicPatternHost } from "../dynamic/dynamic-binding-pattern.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { CLASS_HERITAGE_HELPER } from "../program/dynamic-realm-calls.js";
import { irFunctionBodyReturnsValue } from "../functions/function-body-shape.js";
import { boxedBoolean, boxedString } from "../objects/boxed-constants.js";
import { emitComputedElementKey, emitPropertyKey } from "../objects/element-key.js";
import { FULL_DATA_DESCRIPTOR, NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { emitDefineElementData } from "../objects/define-data-property.js";
import { emitRecord, recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { instanceInitializerName, runInitializer, type ClassInitializer } from "./class-initializer-units.js";
import {
  classRecordContract,
  classRecordName,
  holdsClassRecord,
  keepClassOfRecord,
  keepDecoratedClass,
  keepPrototypeOfRecord,
  readsHome,
  takesClassRecord,
} from "./class-record.js";
import { accessorFunctions, isAccessorStorage } from "./auto-accessor-text.js";
import {
  decorateAccessor,
  decorateField,
  decorateValue,
  defineInDecorationOrder,
  evaluateDecorators,
  initializerList,
  makeInitializerList,
  type DecoratorHost,
  type ElementDefinition,
  type EvaluatedDecorator,
} from "./class-decorators.js";
import { defineMetadata, emitMetadata, type Decorated, type NamedElement } from "./decorator-context.js";
import { emitInitializerList, runInitializerList } from "./extra-initializers.js";
import { derivedConstructorContract } from "./derived-constructors.js";
import { privateMethodSlot } from "./private-elements.js";
import {
  classHeritage,
  evaluatedFieldKey,
  evaluatedKey,
  findConstructorImplementation,
  hasDecoratedMethod,
  hasDecorators,
  isClassConstructor,
  isDecorated,
  isDerivedConstructor,
  isErasedField,
  isPrivateMethod,
  isStaticElement,
  isTopLevelClass,
  placementOf,
  runsInitializer,
  type PrivateFieldDeclaration,
} from "../../shared/class-syntax.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });

/**
 * A class member whose code is a unit of its own here: a method, an accessor or the constructor, with a body. (#8336)
 * The fields of a class share its initializer units (`class-initializers.ts`); a static block is refused at select.
 */
export type ClassMemberDeclaration = ts.MethodDeclaration | ts.AccessorDeclaration | ts.ConstructorDeclaration;

export function isClassMemberDeclaration(node: ts.Node | undefined): node is ClassMemberDeclaration {
  return (
    node !== undefined &&
    (ts.isMethodDeclaration(node) || ts.isAccessor(node) || ts.isConstructorDeclaration(node)) &&
    node.body !== undefined &&
    ts.isClassLike(node.parent)
  );
}

/**
 * (#8329) A member whose code is a closure of the code that evaluates its class: any but a top-level class
 * declaration's, which is a unit (the inventory's rule, `liftClassMethods`).
 */
export function isMemberClosure(node: ts.Node): node is ClassMemberDeclaration {
  return isClassMemberDeclaration(node) && !isTopLevelClass(node.parent);
}

/**
 * A member unit's contract: each parameter the dynamic value, and the result too where the body returns a value
 * (a constructor's object result replaces the new object, `dynamicConstruct`), else none: the trampoline answers
 * `undefined`. A setter has no result whatever it returns: its lowering discards the value ([[Set]] ignores it).
 * (#7844) A base class's constructor that reads `new.target` leads with it (`newTargetContract`). (#8124) A generator
 * method leads with its function object and answers its generator object, (#8364) an async method its promise. (#8167) A
 * derived class's constructor leads with its frame and always answers its completion value, which its trampoline
 * completes (`derived-constructors.ts`).
 */
export function classMemberContract(member: ClassMemberDeclaration, lane: boolean): IrDirectCallSignature {
  const framed = isClassFrameMethod(member);
  const result =
    framed || isDerivedConstructor(member) || (!ts.isSetAccessor(member) && irFunctionBodyReturnsValue(member.body!));
  return {
    params: member.parameters.map(() => DYNAMIC),
    returnType: result ? DYNAMIC : null,
    ...newTargetContract(member, lane),
    ...derivedConstructorContract(member),
    ...classRecordContract(member, lane),
    ...functionObjectContract(member),
  };
}

/** The resolver's answers a class value is made from. */
export interface ClassValueResolver {
  /** (#7840) What the function object of a class (its constructor) or of a class method calls. */
  sourceCallableUnit?(declaration: SourceCallableUnit["declaration"]): SourceCallableUnit;
}

/** The slice of the lowering context a class value is made in: (#8159) its computed keys lower in the class's scope. */
export interface ClassValueHost
  extends
    FunctionValueHost,
    DecoratorHost,
    Pick<CaptureCellContext, "scope">,
    Pick<LaneContext, "checker">,
    Pick<DynamicPatternHost<unknown>, "lowerDynamic"> {
  /** (#8329) A closure of `member`'s code over the bindings in scope, with `signature`. */
  memberClosure(member: ClassMemberDeclaration, signature: IrClosureSignature): IrValueId;
  /** (#8329) A host over a scope of its own, inside this one, without the outer binding `hidden`. */
  classScope(hidden?: string): ClassValueHost;
  /** (#8329) Binds `name` in scope to `value`, a cell of a dynamic value or (#8336) an instance initializer. */
  bindLocal(name: string, value: IrValueId): void;
  /** (#8336) The closure of an initializer of a nested class over the bindings in scope, as a callable. */
  initializerClosure(initializer: ClassInitializer): IrValueId;
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> &
    ClassValueResolver &
    LaneResolver &
    Pick<ModuleInitResolver, "declarationHome"> &
    Pick<IrFromAstResolver, "siteHome" | "oneRunHome">;
}

/**
 * A class's or an element's callable and what its trampoline holds: (#8329) where its code is no unit, the closure of
 * that code, which has the contract a unit would have and always a result (a closure that returns none answers
 * `undefined`).
 */
function sourceCallable(
  cx: ClassValueHost,
  declaration: ts.ClassLikeDeclaration | ClassMemberDeclaration,
  held?: SourceCallableCaptures,
) {
  const callable = cx.resolver!.sourceCallableUnit!(declaration);
  const member = ts.isClassLike(declaration) ? findConstructorImplementation(declaration) : declaration;
  if (callable.unit || !isClassMemberDeclaration(member)) return { callable, captures: held };
  const contract = { ...classMemberContract(member, true), returnType: DYNAMIC };
  const signature = { params: closureParameters(contract), returnType: DYNAMIC };
  // A trampoline's captures are carriers: the closure is held as the callable it is.
  const code = cx.builder.emitCallablePack(cx.memberClosure(member, signature), signature);
  return { callable: { ...callable, contract }, captures: { ...held, code } };
}

/** The parameters of a member closure: its contract's leading ones, in `leadingEnvironment`'s order, then its own. */
function closureParameters(contract: IrDirectCallSignature): IrType[] {
  return [
    ...(contract.leadingNewTarget ? [DYNAMIC] : []),
    ...Array.from({ length: contract.leadingDerivedFrame ?? 0 }, () => DYNAMIC),
    ...(contract.leadingClassRecord ? [DYNAMIC] : []),
    ...(contract.leadingFunctionObject ? [DYNAMIC] : []),
    ...contract.params,
  ];
}

/** (#8336) The closure of a nested class's initializer (`emitInitializerClosure`), where it has something to run. */
const initializerClosure = (cx: ClassValueHost, initializer: ClassInitializer): IrValueId | undefined =>
  isTopLevelClass(initializer.node) || !runsInitializer(initializer.node, initializer.placement)
    ? undefined
    : cx.initializerClosure(initializer);

/**
 * (#8336) The instance initializer a nested class's trampoline holds. An explicit derived constructor runs it itself,
 * where `super(…)` returns, so its closure captures it from the scope instead.
 */
function instanceInitializer(cx: ClassValueHost, node: ts.ClassLikeDeclaration): IrValueId | undefined {
  const closure = initializerClosure(cx, { node, placement: "instance" });
  const explicit = findConstructorImplementation(node);
  if (closure === undefined || !explicit || !isDerivedConstructor(explicit)) return closure;
  cx.bindLocal(instanceInitializerName(node), closure);
  return undefined;
}

/**
 * The class's value (ClassDefinitionEvaluation, §15.7.14). (#8329) A class expression's name is bound in a scope of
 * the class's own (steps 2–4), initialized with the value. (#10754) Or it has a global (`names-of-one-run.ts`).
 */
export function emitClassValue(cx: ClassValueHost, node: ts.ClassLikeDeclaration, name?: IrValueId): IrValueId {
  if (!ts.isClassExpression(node) || !node.name) return defineClass(cx, node, name);
  const { text } = node.name;
  const home = cx.resolver?.oneRunHome?.(text, node);
  if (!home) return defineNamedClass(cx.classScope(), node, name);
  return defineClass(cx.classScope(text), node, name, (value) => cx.builder.emitGlobalSet(home.globalRef, value));
}

/**
 * (#8329) The value of a class whose name is a binding of `cx`'s scope: a cell its member closures capture before
 * the definition, which initializes it. (#9182) Code that may run before that tests it.
 */
function defineNamedClass(cx: ClassValueHost, node: ts.ClassLikeDeclaration, name?: IrValueId): IrValueId {
  const { text: className } = node.name!;
  const binding = bindUninitialized(className, namesItselfEarly(cx.checker!, node), cx);
  return defineClass(cx, node, name, (value) => initializeCell(className, binding, value, cx));
}

/**
 * (#8167) The class's heritage first, then its constructor's function object (holding the heritage, which
 * `super(…)` constructs unless the program changes prototypes) and the checks and links of its heritage (`__ir_class_heritage`): its
 * `prototype`'s and its constructor's [[Prototype]]; then each method and accessor in source order, on its
 * `prototype` or, when static, on the constructor itself (§15.7.14 steps 8, 13 and 29, ClassElementEvaluation of each
 * element). (#8356) A field's computed key is evaluated in that order too and kept in the class's record
 * (`class-record.ts`), a fresh one for each evaluation of the class; (#8385) so is the function object of a private
 * method or accessor, which is no property of either home. (#8336) The static initializer unit defines the static
 * elements after every element (step 31), once `initializeBinding` has initialized the class's name binding, which an
 * initializer may read (step 27).
 *
 * (#9161) A class with decorators (`class-decorators.ts`) evaluates them with the class and its elements, and calls them
 * once every element is evaluated. Its elements are defined then too, since a decorator may replace one, and the name
 * binding and the answer are the value the class's own decorators leave, which gets the static fields and is the `this` of
 * the static blocks and (#10131) of the initializers those decorators added, which run last.
 */
function defineClass(
  cx: ClassValueHost,
  node: ts.ClassLikeDeclaration,
  name?: IrValueId,
  initializeBinding?: (classValue: IrValueId) => void,
): IrValueId {
  const b = cx.builder;
  const classDecorators = evaluateDecorators(cx, node);
  const heritageExpression = classHeritage(node);
  const heritage = heritageExpression && cx.lowerDynamic(heritageExpression);
  const record = holdsClassRecord(node) ? emitRecord(b) : undefined;
  const own = sourceCallable(cx, node, { heritage, record, initializer: instanceInitializer(cx, node) });
  const classValue = emitSourceCallableObject(cx, own.callable, name, own.captures);
  if (record !== undefined) keepClassOfRecord(b, node, record, classValue);
  // Read before a static element can take the place of the class's `name`.
  const className = classDecorators.length > 0 ? b.emitDynMemberGet(classValue, boxedString(b, "name")) : undefined;
  const elements = node.members.filter(isClassElement).filter((member) => !isPrivateMethod(member));
  // A value id of 0 is a value: the first one a module-init chunk makes.
  const derived = heritage !== undefined;
  const isHome = readsHome(node, "instance");
  const homes = {
    constructor: elements.some(isStaticElement) || derived ? b.emitCoerceToExternref(classValue) : undefined,
    prototype:
      elements.every(isStaticElement) && !derived && !isHome
        ? undefined
        : b.emitCoerceToExternref(b.emitDynMemberGet(classValue, boxedString(b, "prototype"))),
  };
  if (isHome) keepPrototypeOfRecord(b, record!, homes.prototype!);
  if (derived)
    b.emitCall(irRuntimeFuncRef(CLASS_HERITAGE_HELPER), [heritage, homes.prototype!, homes.constructor!], DYNAMIC);
  const keys = record === undefined ? cx : recordScope(cx, node, record);
  const metadata = hasDecorators(node) ? emitMetadata(b, heritage) : undefined;
  for (const placement of ["instance", "static"] as const)
    if (hasDecoratedMethod(node, placement)) makeInitializerList(b, record!, placement);
  const evaluation: ElementEvaluation = { cx, keys, homes, record, metadata };
  const pending: ElementDefinition[] = [];
  const decorated = node.members.some(isDecorated);
  const evaluatedWithStorage = new Set<ts.ClassElement>(
    node.members.filter(isAccessorStorage).filter(isDecorated).flatMap(accessorFunctions),
  );
  for (const element of node.members) {
    if (evaluatedWithStorage.has(element)) continue;
    const define = evaluateElement(evaluation, element);
    if (define && decorated) pending.push({ element, define });
    else define?.();
  }
  defineInDecorationOrder(pending);
  const added = className === undefined ? undefined : emitInitializerList(b);
  const answer =
    added === undefined
      ? classValue
      : decorateValue(cx, classDecorators, classValue, {
          kind: "class",
          name: className!,
          metadata: metadata!,
          initializers: added,
        });
  if (record !== undefined) keepDecoratedClass(b, node, record, answer);
  if (metadata !== undefined) defineMetadata(b, metadata, answer);
  initializeBinding?.(answer);
  const initializer = own.callable.initializers?.static ?? initializerClosure(cx, { node, placement: "static" });
  if (initializer !== undefined) runInitializer(b, initializer, answer, record);
  if (added !== undefined) runInitializerList(b, added, answer);
  return answer;
}

/**
 * What the elements of one evaluation of a class are made from; `keys` is where their decorators and keys evaluate, and
 * `metadata` is what their decorators get, in a class that has some.
 */
interface ElementEvaluation {
  readonly cx: ClassValueHost;
  readonly keys: ClassValueHost;
  readonly homes: { readonly constructor?: IrValueId; readonly prototype?: IrValueId };
  readonly record: IrValueId | undefined;
  readonly metadata: IrValueId | undefined;
}

/**
 * ClassElementEvaluation: the element's decorators, its key and its function object. The answer calls the decorators
 * and defines a method or accessor, or keeps what a field's decorators answer; none for an element with neither.
 */
function evaluateElement(evaluation: ElementEvaluation, member: ts.ClassElement): (() => void) | undefined {
  const { cx, keys, record } = evaluation;
  const b = cx.builder;
  const decorators = evaluateDecorators(keys, member);
  const fieldKey = record !== undefined && evaluatedFieldKey(member);
  if (fieldKey)
    setRecordSlot(
      b,
      record,
      fieldKeySlot(member.parent as ts.ClassLikeDeclaration, member),
      emitPropertyKey(keys, fieldKey),
    );
  if (ts.isPropertyDeclaration(member)) {
    if (decorators.length === 0 || isErasedField(member)) return undefined;
    if (isAccessorStorage(member)) return evaluateAccessor(evaluation, member, decorators);
    return () => {
      const initializers = makeInitializerList(b, record!, member);
      const decorated = decoratedElement(evaluation, member, "field", fieldName(b, member, record!), initializers);
      decorateField(cx, decorators, member, decorated);
    };
  }
  if (!isClassElement(member)) return undefined;
  const { value, name, define } = evaluateFunction(evaluation, member);
  if (decorators.length === 0) return () => define(value);
  return () => {
    const initializers = initializerList(b, record!, placementOf(member));
    const decorated = decoratedElement(
      evaluation,
      member,
      DECORATED_KIND[descriptorField(member)],
      name(),
      initializers,
    );
    define(decorateValue(cx, decorators, value, decorated));
  };
}

/** (#10131) The decorated auto-accessor whose value `storage` holds: its getter and setter are evaluated and defined here. */
function evaluateAccessor(
  evaluation: ElementEvaluation,
  storage: PrivateFieldDeclaration,
  decorators: readonly EvaluatedDecorator[],
): () => void {
  const { cx, record } = evaluation;
  const [getter, setter] = accessorFunctions(storage);
  const [get, set] = [getter, setter].map((member) => evaluateFunction(evaluation, member));
  return () => {
    const initializers = makeInitializerList(cx.builder, record!, storage);
    const decorated = decoratedElement(evaluation, getter, "accessor", get!.name(), initializers);
    const pair = decorateAccessor(cx, decorators, storage, { get: get!.value, set: set!.value }, decorated);
    get!.define(pair.get);
    set!.define(pair.set);
  };
}

const decoratedElement = (
  { record, metadata }: ElementEvaluation,
  member: ts.ClassElement,
  kind: Decorated["kind"],
  name: IrValueId,
  initializers: IrValueId,
): Decorated => ({
  kind,
  name,
  element: { node: member as NamedElement, record: record! },
  metadata: metadata!,
  initializers,
});

/** The function object of a method or an accessor, the name its decorators get, and what defines it or its replacement. */
interface EvaluatedFunction {
  readonly value: IrValueId;
  readonly name: () => IrValueId;
  readonly define: (value: IrValueId) => void;
}

function evaluateFunction(
  { cx, keys, homes, record }: ElementEvaluation,
  member: ClassMemberDeclaration,
): EvaluatedFunction {
  const b = cx.builder;
  const functionObject = (functionName?: IrValueId) => {
    const element = sourceCallable(cx, member, takesClassRecord(member, true) ? { record } : undefined);
    return emitSourceCallableObject(cx, element.callable, functionName, element.captures);
  };
  if (record !== undefined && isPrivateMethod(member))
    return {
      value: functionObject(),
      name: () => text(b, member.name.text),
      define: (value) => setRecordSlot(b, record, privateMethodSlot(member), value),
    };
  const home = homes[isStaticElement(member) ? "constructor" : "prototype"]!;
  const key = elementKey(keys, member);
  const field = descriptorField(member);
  return {
    value: functionObject(key.functionName),
    name: () => key.value,
    define: (value) => defineElement(b, home, key.value, { field, value, enumerable: false }),
  };
}

const descriptorField = (member: ts.ClassElement) =>
  ts.isGetAccessor(member) ? "get" : ts.isSetAccessor(member) ? "set" : "value";

const DECORATED_KIND = { get: "getter", set: "setter", value: "method" } as const;

/** (#9161) The name a field's decorators get: its key, or a private name's text. */
function fieldName(b: IrFunctionBuilder, field: ts.PropertyDeclaration, record: IrValueId): IrValueId {
  if (evaluatedKey(field.name)) return recordSlot(b, record, fieldKeySlot(field.parent, field));
  return ts.isPrivateIdentifier(field.name) ? text(b, field.name.text) : literalNameKey(b, field.name);
}

/** (#9031) The scope a class's computed keys evaluate in: a private name of the class is read from its `record`. */
function recordScope(cx: ClassValueHost, node: ts.ClassLikeDeclaration, record: IrValueId): ClassValueHost {
  const scope = cx.classScope();
  scope.bindLocal(classRecordName(node), record);
  return scope;
}

/** The slot of a class's record that holds `field`'s key: the field's position among the class's elements. */
export const fieldKeySlot = (node: ts.ClassLikeDeclaration, field: ts.ClassElement): string =>
  String(node.members.indexOf(field));

/** A member defined as a property of a home: any but the class's constructor (`static constructor() {}` is one). */
const isClassElement = (member: ts.ClassElement): member is ClassMemberDeclaration =>
  isClassMemberDeclaration(member) && !isClassConstructor(member);

/**
 * An element's property key, as the realm's define takes it, and (#8159) for a computed key the key's part of the name
 * SetFunctionName gives the element's function (§10.2.9; `emitFunctionObjectInit` adds an accessor's prefix). A
 * literal key is its text, and
 * the function keeps its own name. A computed key is evaluated here, in element order, and converted once
 * (§13.2.5.4 ComputedPropertyName: ToPropertyKey, `PROPERTY_KEY_HELPER`), before the element's function exists.
 */
function elementKey(
  cx: ClassValueHost,
  member: ClassMemberDeclaration,
): { readonly value: IrValueId; readonly functionName?: IrValueId } {
  if (ts.isConstructorDeclaration(member)) return { value: text(cx.builder, "constructor") };
  const computed = evaluatedKey(member.name);
  if (!computed) return { value: literalNameKey(cx.builder, member.name) };
  return emitComputedElementKey(cx, computed, true);
}

/** The property key of a name that evaluates nothing ({@link evaluatedKey}): its text. */
export const literalNameKey = (b: IrFunctionBuilder, name: ts.PropertyName) => text(b, propertyKeyFunctionName(name)!);

const text = (b: IrFunctionBuilder, value: string) => b.emitCoerceToExternref(boxedString(b, value));

/** A class element's property descriptor: its one function or value, and whether it is enumerable. */
interface ElementDescriptor {
  readonly field: "value" | "get" | "set";
  readonly value: IrValueId;
  readonly enumerable: boolean;
}

/** What a class element is defined on: an ordinary object or a function the realm made, or any object. */
type ElementHome = "ordinary" | "any";

/**
 * DefinePropertyOrThrow(`home`, `key`, descriptor) of a class element (§10.2.8 DefineMethodProperty; §15.4.5 for an
 * accessor; (#8336) §7.3.32 DefineField): `value` as the descriptor's `field`, configurable, a data property writable,
 * and only a field enumerable. The realm's `define-data` / `define-accessor` take an ordinary object only, and a
 * static element's home is a function object, so both homes go through `define-element-data` and
 * `descriptor-define`, `Object.defineProperty`'s realm half, which take either. On any other object the define is the
 * whole `Object.defineProperty`, with its guards and a Proxy's trap. The attributes are a record of the realm
 * (`realm-record.ts`), without a prototype: ToPropertyDescriptor reads nothing the program can add.
 */
export function defineElement(
  b: IrFunctionBuilder,
  home: IrValueId,
  key: IrValueId,
  { field, value, enumerable }: ElementDescriptor,
  homeKind: ElementHome = "ordinary",
): void {
  if (field === "value" && homeKind === "ordinary") {
    const word = enumerable ? FULL_DATA_DESCRIPTOR : NON_ENUMERABLE_DATA_DESCRIPTOR;
    emitDefineElementData(b, home, key, b.emitCoerceToExternref(value), word);
    return;
  }
  const attributes = emitRecord(b);
  const flag = (name: string, value: boolean) => setRecordSlot(b, attributes, name, boxedBoolean(b, value));
  setRecordSlot(b, attributes, field, value);
  flag("enumerable", enumerable);
  flag("configurable", true);
  if (field === "value") flag("writable", true);
  const args = [home, key, b.emitCoerceToExternref(attributes)];
  if (homeKind === "ordinary") b.emitCall(irIntrinsicFuncRef("js.object.descriptor-define"), args, null);
  else b.emitCall(irRuntimeFuncRef(objectStaticHelper("defineProperty")), args, DYNAMIC);
}

/**
 * A class statement on the Prepared lane (BindingClassDeclarationEvaluation, §15.7.15): the class's value, then the
 * initialization of its binding. Off the lane the ordinary pipeline's class arms keep the statement.
 *
 * - A top-level statement's binding is its home, where a read of it has one (`declarationsReadAsValues`). (#9735) Its
 *   inner name is another where the program writes the binding (`site-homes.ts`). (#8825) The
 *   home's TDZ slot, which reads outside the class test, ends after the definition (`readsInnerClassName`).
 * - (#10808) A nested statement's is a global where its function runs once (`names-of-one-run.ts`).
 * - (#8925) Else it is the one its block's entry made for code that names the class earlier; the class's
 *   inner name is then a binding of its own.
 * - (#9735) So it is where the program writes the binding (`keepsInnerName`).
 * - (#8329) Any other nested statement's is made here and (#8336) is the class's inner name too, so it is initialized
 *   before a static field's initializer runs; a definition that such an initializer aborts leaves it initialized.
 */
export function lowerClassDeclaration(statement: ts.ClassDeclaration, cx: ClassValueHost): boolean {
  if (!onPreparedDynamicLane(cx.resolver)) return false;
  const isNested = !ts.isSourceFile(statement.parent);
  const home = isNested
    ? cx.resolver!.oneRunHome?.(statement.name!.text, statement.parent)
    : cx.resolver!.declarationHome?.(statement);
  if (isNested && !home) {
    const definition = () => defineNamedClass(cx.classScope(), statement);
    if (initializeEntryLexical(statement, definition, cx)) return true;
    const { text } = statement.name!;
    if (keepsInnerName(cx.checker!, statement))
      initializeCell(text, bindUninitialized(text, false, cx), definition(), cx);
    else defineNamedClass(cx, statement);
    return true;
  }
  const homes = [home?.globalRef, cx.resolver!.siteHome?.(statement)].filter((each) => each !== undefined);
  defineClass(cx, statement, undefined, (value) => homes.forEach((each) => cx.builder.emitGlobalSet(each, value)));
  if (home) endTdz(cx.builder, home);
  return true;
}
