// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) A class as a value on the Prepared path: ClassDefinitionEvaluation (§15.7.14), with (#8159) the computed keys,
 * (#8167) the heritage and (#8336) the static fields it evaluates. Select keeps the rest out
 * (`prepared-class-refusals.ts`): code of a definition no lowering takes, and members and uses the path does not have.
 *
 * The class is a function object with an ordinary prototype, not the ordinary pipeline's class struct (`IrClassShape`,
 * `_new` / `_init`): its constructor is the function object of the class (`emitSourceCallableObject`, the class kind
 * of `emitFunctionObjectInit`: a non-writable `prototype`) over its constructor unit, and each method or (#7961)
 * accessor is one over its own unit, defined on that prototype or, when static, on the constructor (§15.4.5
 * MethodDefinitionEvaluation). Every member unit has the all-dynamic contract, since only the dispatcher calls it,
 * which also installs its receiver (`this`): no call is planned to a member unit directly
 * (`program-source-direct-calls.ts` plans calls of function declarations only).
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
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import type { DynamicPatternHost } from "../dynamic/dynamic-binding-pattern.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { CLASS_HERITAGE_HELPER } from "../program/dynamic-realm-calls.js";
import { irFunctionBodyReturnsValue } from "../functions/function-body-shape.js";
import { emitComputedElementKey, emitPropertyKey } from "../objects/element-key.js";
import { classHeritage, derivedConstructorContract, isDerivedConstructor } from "./derived-constructors.js";
import { isErasedField, isStaticElement } from "../../shared/class-syntax.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });
const EXTERNAL = irVal({ kind: "externref" });
const NUMBER = irVal({ kind: "f64" });
const BOOLEAN = irVal({ kind: "i32", boolean: true });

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
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> &
    ClassValueResolver &
    LaneResolver & {
      resolveModuleBinding?(node: ts.Identifier): ModuleBindingGlobal | undefined;
    };
}

/**
 * The class's value: (#8167) its heritage first, then its constructor's function object (holding the heritage, which a
 * derived constructor's `super` reads) and the checks and links of its heritage (`__ir_class_heritage`): its
 * `prototype`'s and its constructor's [[Prototype]]; then each method and accessor in source order, on its
 * `prototype` or, when static, on the constructor itself (§15.7.14 steps 8, 13 and 29, ClassElementEvaluation of each
 * element). (#8336) A static field's key is evaluated in that order too, and the static initializer unit defines the
 * fields after every element (step 31), once `initializeBinding` has initialized the class's name binding, which an
 * initializer may read (step 27).
 */
export function emitClassValue(
  cx: ClassValueHost,
  node: ts.ClassLikeDeclaration,
  name?: IrValueId,
  initializeBinding?: (classValue: IrValueId) => void,
): IrValueId {
  const unitOf = cx.resolver!.sourceCallableUnit!;
  const b = cx.builder;
  const heritageExpression = classHeritage(node);
  const heritage = heritageExpression && cx.lowerDynamic(heritageExpression);
  const unit = unitOf(node);
  const classValue = emitSourceCallableObject(cx, unit, name, heritage);
  const elements = node.members.filter((member): member is ClassElementDeclaration | ts.PropertyDeclaration =>
    ts.isPropertyDeclaration(member)
      ? isStaticElement(member) && !isErasedField(member)
      : isClassMemberDeclaration(member) && !ts.isConstructorDeclaration(member),
  );
  // A value id of 0 is a value: the first one a module-init chunk makes.
  const derived = heritage !== undefined;
  const homes = {
    constructor: elements.some(isStaticElement) || derived ? b.emitCoerceToExternref(classValue) : undefined,
    prototype:
      elements.every(isStaticElement) && !derived
        ? undefined
        : b.emitCoerceToExternref(
            b.emitDynMemberGet(classValue, b.emitBox(b.emitStringConst("prototype"), irDynamic(JS_TAG_IDS.String))),
          ),
  };
  if (derived)
    b.emitCall(irRuntimeFuncRef(CLASS_HERITAGE_HELPER), [heritage, homes.prototype!, homes.constructor!], DYNAMIC);
  const fieldKeys: IrValueId[] = [];
  for (const member of elements) {
    if (ts.isPropertyDeclaration(member)) {
      const computed = evaluatedKey(member.name);
      if (computed) fieldKeys.push(emitPropertyKey(cx, computed));
      continue;
    }
    const home = homes[isStaticElement(member) ? "constructor" : "prototype"]!;
    const field = ts.isGetAccessor(member) ? "get" : ts.isSetAccessor(member) ? "set" : "value";
    const key = elementKey(cx, member);
    const callable = emitSourceCallableObject(cx, unitOf(member), key.functionName);
    defineElement(b, home, key.value, { field, value: callable, enumerable: false });
  }
  initializeBinding?.(classValue);
  if (unit.initializers?.static) b.emitCall(unit.initializers.static, [classValue, ...fieldKeys], null);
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
  const computed = evaluatedKey(member.name);
  if (!computed) return { value: literalNameKey(cx.builder, member.name) };
  return emitComputedElementKey(cx, computed, true);
}

/** The property key of a name that evaluates nothing ({@link evaluatedKey}): its text. */
export const literalNameKey = (b: IrFunctionBuilder, name: ts.PropertyName) => text(b, propertyKeyFunctionName(name)!);

const text = (b: IrFunctionBuilder, value: string) =>
  b.emitCoerceToExternref(b.emitBox(b.emitStringConst(value), irDynamic(JS_TAG_IDS.String)));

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
 * static element's home is a function object, so both homes go through `descriptor-define`,
 * `Object.defineProperty`'s realm half, which takes either. On any other object the define is the whole
 * `Object.defineProperty`, with its guards and a Proxy's trap. The attributes object has no prototype:
 * ToPropertyDescriptor reads nothing the program can add.
 */
export function defineElement(
  b: IrFunctionBuilder,
  home: IrValueId,
  key: IrValueId,
  { field, value, enumerable }: ElementDescriptor,
  homeKind: ElementHome = "ordinary",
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
  attribute(field, b.emitCoerceToExternref(value));
  attribute("enumerable", flag(enumerable));
  attribute("configurable", flag(true));
  if (field === "value") attribute("writable", flag(true));
  if (homeKind === "ordinary")
    b.emitCall(irIntrinsicFuncRef("js.object.descriptor-define"), [home, key, attributes], null);
  else b.emitCall(irRuntimeFuncRef(objectStaticHelper("defineProperty")), [home, key, attributes], DYNAMIC);
}

/**
 * A top-level class statement on the Prepared lane (BindingClassDeclarationEvaluation, §15.7.15): the class's value
 * and the initialization of its binding's home, where a read of the binding has one (`declarationsReadAsValues`).
 * (#8336) The one home is the class's inner name binding too, so it is initialized before a static field's
 * initializer runs; a definition that such an initializer aborts leaves it initialized.
 * Any other class statement keeps its lowering: off the lane the ordinary pipeline's class arms, on it the refusal of
 * a nested class that takes part in the value path (`prepared-class-refusals.ts`).
 */
export function lowerClassDeclaration(statement: ts.ClassDeclaration, cx: ClassValueHost): boolean {
  if (!onPreparedDynamicLane(cx.resolver) || !ts.isSourceFile(statement.parent)) return false;
  const home = statement.name && cx.resolver!.resolveModuleBinding?.(statement.name);
  emitClassValue(cx, statement, undefined, (value) => home && cx.builder.emitGlobalSet(home.globalRef, value));
  return true;
}
