// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) A class as a value on the Prepared path: ClassDefinitionEvaluation (§15.7.14) of a class whose definition
 * evaluates nothing. Select keeps the rest out: #7488's refusal what the definition would run, and
 * `prepared-class-refusals.ts` the members and uses this step does not take.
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
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrFunctionBuilder } from "../builder.js";
import { propertyKeyFunctionName } from "../../shared/named-evaluation.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrDirectCallSignature, ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { newTargetContract } from "../functions/this-binding.js";
import { isClassGeneratorMethod } from "../async/generator-selection.js";
import {
  emitSourceCallableObject,
  type FunctionValueHost,
  type SourceCallableUnit,
} from "../functions/function-declaration-values.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrClosureSignature, type IrType, type IrValueId } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import type { DynamicPatternHost } from "../dynamic/dynamic-binding-pattern.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { CLASS_HERITAGE_HELPER } from "../program/dynamic-realm-calls.js";
import { irFunctionBodyReturnsValue } from "../functions/function-body-shape.js";
import { emitComputedElementKey } from "../objects/element-key.js";
import {
  classHeritage,
  DERIVED_FRAME,
  derivedConstructorContract,
  isDerivedConstructor,
} from "./derived-constructors.js";
import { findConstructorImplementation } from "../../shared/class-syntax.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });
const EXTERNAL = irVal({ kind: "externref" });
const NUMBER = irVal({ kind: "f64" });
const BOOLEAN = irVal({ kind: "i32", boolean: true });

/**
 * A class member whose code is a unit of its own here: a method, an accessor or the constructor, with a body. The
 * other members with code (field initializers, static blocks) are refused at select until their own step.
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
  return isClassMemberDeclaration(node) && !(ts.isClassDeclaration(node.parent) && ts.isSourceFile(node.parent.parent));
}

/**
 * A member unit's contract: each parameter the dynamic value, and the result too where the body returns a value
 * (a constructor's object result replaces the new object, `dynamicConstruct`), else none: the trampoline answers
 * `undefined`. A setter has no result whatever it returns: its lowering discards the value ([[Set]] ignores it).
 * (#7844) A constructor that reads `new.target` leads with it (`newTargetContract`). (#8124) A generator method leads
 * with its function object and answers its generator object. (#8167) A derived class's constructor leads with its
 * frame and always answers its completion value, which its trampoline completes (`derived-constructors.ts`).
 */
export function classMemberContract(member: ClassMemberDeclaration, lane: boolean): IrDirectCallSignature {
  const generator = isClassGeneratorMethod(member);
  const result =
    generator ||
    isDerivedConstructor(member) ||
    (!ts.isSetAccessor(member) && irFunctionBodyReturnsValue(member.body!));
  return {
    params: member.parameters.map(() => DYNAMIC),
    returnType: result ? DYNAMIC : null,
    ...newTargetContract(member, lane),
    ...derivedConstructorContract(member),
    ...(generator && { leadingFunctionObject: true as const }),
  };
}

/** The resolver's answers a class value is made from. */
export interface ClassValueResolver {
  /** (#7840) What the function object of a class (its constructor) or of a class method calls. */
  sourceCallableUnit?(declaration: SourceCallableUnit["declaration"]): SourceCallableUnit;
}

/** The slice of the lowering context a class value is made in: (#8159) its computed keys lower in the class's scope. */
export interface ClassValueHost extends FunctionValueHost, Pick<DynamicPatternHost<unknown>, "lowerDynamic"> {
  /** (#8329) A closure of `member`'s code over the bindings in scope, with `signature`. */
  memberClosure(member: ClassMemberDeclaration, signature: IrClosureSignature): IrValueId;
  /** (#8329) A host over a scope of its own, inside this one. */
  classScope(): ClassValueHost;
  readonly scope: Map<string, ScopeBinding>;
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> &
    ClassValueResolver &
    LaneResolver & {
      resolveModuleBinding?(node: ts.Identifier): ModuleBindingGlobal | undefined;
    };
}

/**
 * A class's or an element's callable and what its trampoline holds: (#8329) where its code is no unit, the closure of
 * that code, which has the contract a unit would have and always a result (a closure that returns none answers
 * `undefined`).
 */
function sourceCallable(
  cx: ClassValueHost,
  declaration: ts.ClassLikeDeclaration | ClassElementDeclaration,
  heritage?: IrValueId,
) {
  const callable = cx.resolver!.sourceCallableUnit!(declaration);
  const member = ts.isClassLike(declaration) ? findConstructorImplementation(declaration) : declaration;
  if (callable.unit || !isClassMemberDeclaration(member)) return { callable, captures: { heritage } };
  const contract = { ...classMemberContract(member, true), returnType: DYNAMIC };
  const signature = { params: closureParameters(contract), returnType: DYNAMIC };
  // A trampoline's captures are carriers: the closure is held as the callable it is.
  const code = cx.builder.emitCallablePack(cx.memberClosure(member, signature), signature);
  return { callable: { ...callable, contract }, captures: { heritage, code } };
}

/** The parameters of a member closure: its contract's leading ones, in `leadingEnvironment`'s order, then its own. */
function closureParameters(contract: IrDirectCallSignature): IrType[] {
  return [
    ...(contract.leadingNewTarget ? [DYNAMIC] : []),
    ...(contract.leadingDerivedFrame ? DERIVED_FRAME : []),
    ...(contract.leadingFunctionObject ? [DYNAMIC] : []),
    ...contract.params,
  ];
}

/**
 * The class's value (ClassDefinitionEvaluation, §15.7.14). (#8329) A class expression's name is bound in a scope of
 * the class's own (steps 2–4), initialized with the value.
 */
export function emitClassValue(cx: ClassValueHost, node: ts.ClassLikeDeclaration, name?: IrValueId): IrValueId {
  if (!ts.isClassExpression(node) || !node.name) return defineClass(cx, node, name);
  return defineNamedClass(cx.classScope(), node, name);
}

/**
 * (#8329) The value of a class whose name is a binding of `cx`'s scope: a cell its member closures capture before
 * the definition, which then initializes it.
 */
function defineNamedClass(cx: ClassValueHost, node: ts.ClassLikeDeclaration, name?: IrValueId): IrValueId {
  const inner = irDynamic();
  const cell = cx.builder.emitRefCellNew(cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined), inner);
  cx.scope.set(node.name!.text, { kind: "local", value: cell, type: { kind: "boxed", inner } });
  const value = defineClass(cx, node, name);
  cx.builder.emitRefCellSet(cell, value);
  return value;
}

/**
 * (#8167) The class's heritage first, then its constructor's function object (holding the heritage, which a
 * derived constructor's `super` reads) and the checks and links of its heritage (`__ir_class_heritage`): its
 * `prototype`'s and its constructor's [[Prototype]]; then each method and accessor in source order, on its
 * `prototype` or, when static, on the constructor itself (§15.7.14 steps 8, 13 and 29, ClassElementEvaluation of each
 * element).
 */
function defineClass(cx: ClassValueHost, node: ts.ClassLikeDeclaration, name?: IrValueId): IrValueId {
  const b = cx.builder;
  const heritageExpression = classHeritage(node);
  const heritage = heritageExpression && cx.lowerDynamic(heritageExpression);
  // A value's id may be 0: every test of the heritage is one of its presence.
  const derived = heritage !== undefined;
  const own = sourceCallable(cx, node, heritage);
  const classValue = emitSourceCallableObject(cx, own.callable, name, own.captures);
  const elements = node.members.filter(
    (member): member is ClassElementDeclaration =>
      isClassMemberDeclaration(member) && !ts.isConstructorDeclaration(member),
  );
  const isStatic = (member: ts.ClassElement) => (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0;
  const homes = {
    constructor: elements.some(isStatic) || derived ? b.emitCoerceToExternref(classValue) : undefined,
    prototype:
      elements.every(isStatic) && !derived
        ? undefined
        : b.emitCoerceToExternref(
            b.emitDynMemberGet(classValue, b.emitBox(b.emitStringConst("prototype"), irDynamic(JS_TAG_IDS.String))),
          ),
  };
  if (derived)
    b.emitCall(irRuntimeFuncRef(CLASS_HERITAGE_HELPER), [heritage, homes.prototype!, homes.constructor!], DYNAMIC);
  for (const member of elements) {
    const home = homes[isStatic(member) ? "constructor" : "prototype"]!;
    const field = ts.isGetAccessor(member) ? "get" : ts.isSetAccessor(member) ? "set" : "value";
    const key = elementKey(cx, member);
    const element = sourceCallable(cx, member);
    defineElement(
      b,
      home,
      key.value,
      field,
      emitSourceCallableObject(cx, element.callable, key.functionName, element.captures),
    );
  }
  return classValue;
}

type ClassElementDeclaration = Exclude<ClassMemberDeclaration, ts.ConstructorDeclaration>;

/**
 * The expression a computed key evaluates; none for a key that evaluates nothing: a name, or a computed string or
 * numeric literal. Syntactic on purpose: `[('x')]` and `[-1]` are evaluated as any other expression.
 */
export function evaluatedKey(name: ts.PropertyName): ts.Expression | undefined {
  if (!ts.isComputedPropertyName(name)) return undefined;
  const { expression } = name;
  const literal =
    ts.isStringLiteral(expression) || ts.isNumericLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression);
  return literal ? undefined : expression;
}

/**
 * An element's property key, as the realm's define takes it, and (#8159) for a computed key the key's part of the name
 * SetFunctionName gives the element's function (§10.2.9; `emitFunctionObjectInit` adds an accessor's prefix). A
 * literal key is its text, and
 * the function keeps its own name. A computed key is evaluated here, in element order, and converted once
 * (§13.2.5.4 ComputedPropertyName: ToPropertyKey, `PROPERTY_KEY_HELPER`), before the element's function exists.
 */
function elementKey(
  cx: ClassValueHost,
  member: ClassElementDeclaration,
): { readonly value: IrValueId; readonly functionName?: IrValueId } {
  const b = cx.builder;
  const computed = evaluatedKey(member.name);
  if (!computed) return { value: text(b, propertyKeyFunctionName(member.name)!) };
  return emitComputedElementKey(cx, computed, true);
}

const text = (b: IrFunctionBuilder, value: string) => b.emitCoerceToExternref(b.emitStringConst(value));

/**
 * DefinePropertyOrThrow(`home`, `key`, descriptor) of a class element (§10.2.8 DefineMethodProperty; §15.4.5 for an
 * accessor): `callable` as the descriptor's `field`, configurable and not enumerable, a method writable. The realm's
 * `define-data` / `define-accessor` take an ordinary object only, and a static element's home is a function object,
 * so both homes go through `descriptor-define`, `Object.defineProperty`'s realm half, which takes either. Its
 * attributes object has no prototype: ToPropertyDescriptor reads nothing the program can add.
 */
function defineElement(
  b: IrFunctionBuilder,
  home: IrValueId,
  key: IrValueId,
  field: "value" | "get" | "set",
  callable: IrValueId,
): void {
  const flag = (value: boolean) =>
    b.emitCoerceToExternref(b.emitBox(b.emitConst({ kind: "bool", value }, BOOLEAN), irDynamic(JS_TAG_IDS.Boolean)));
  const attributes = b.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], EXTERNAL)!;
  const attribute = (name: string, value: IrValueId) =>
    b.emitCall(
      irIntrinsicFuncRef("js.object.define-data"),
      [attributes, text(b, name), value, b.emitConst({ kind: "f64", value: FULL_DATA_DESCRIPTOR }, NUMBER)],
      null,
    );
  attribute(field, b.emitCoerceToExternref(callable));
  attribute("enumerable", flag(false));
  attribute("configurable", flag(true));
  if (field === "value") attribute("writable", flag(true));
  b.emitCall(irIntrinsicFuncRef("js.object.descriptor-define"), [home, key, attributes], null);
}

/**
 * A class statement on the Prepared lane (BindingClassDeclarationEvaluation, §15.7.15): the class's value, then the
 * initialization of its binding. A top-level statement's is its home, where a read of the binding has one
 * (`declarationsReadAsValues`); (#8329) a nested statement's is the binding of its block. Off the lane the ordinary
 * pipeline's class arms keep the statement.
 */
export function lowerClassDeclaration(statement: ts.ClassDeclaration, cx: ClassValueHost): boolean {
  if (!onPreparedDynamicLane(cx.resolver)) return false;
  if (!ts.isSourceFile(statement.parent)) {
    defineNamedClass(cx, statement);
    return true;
  }
  const value = emitClassValue(cx, statement);
  const home = statement.name && cx.resolver!.resolveModuleBinding?.(statement.name);
  if (home) cx.builder.emitGlobalSet(home.globalRef, value);
  return true;
}
