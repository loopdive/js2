// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) A class as a value on the Prepared path: ClassDefinitionEvaluation (§15.7.14) of a class whose definition
 * evaluates nothing. Select keeps the rest out: #7488's refusal what the definition would run, and
 * `prepared-class-refusals.ts` the members and uses this step does not take.
 *
 * The class is a function object with an ordinary prototype, not the ordinary pipeline's class struct (`IrClassShape`,
 * `_new` / `_init`): its constructor is the function object of the class (`emitSourceCallableObject`, the class kind
 * of `emitFunctionObjectInit`: a non-writable `prototype`) over its constructor unit, and each method is one over its
 * own unit, defined on its home object (§10.2.8 DefineMethodProperty): that prototype, or (#7841) for a static method
 * the class's function object itself. Every member unit has the all-dynamic contract, since only the dispatcher calls
 * it, which also installs its receiver (`this`): no call is planned to a member unit directly
 * (`program-source-direct-calls.ts` plans calls of function declarations only).
 */
import { ts } from "../ts-api.js";
import { DESCRIPTOR_WORD, FULL_DATA_DESCRIPTOR } from "../shared/contracts/descriptor-word.js";
import { propertyKeyFunctionName } from "../shared/named-evaluation.js";
import { irIntrinsicFuncRef } from "./callable-bindings.js";
import type { IrDirectCallSignature, ModuleBindingGlobal } from "./ast-lowering-plans.js";
import { newTargetContract } from "./this-binding.js";
import {
  emitSourceCallableObject,
  type FunctionValueHost,
  type SourceCallableUnit,
} from "./function-declaration-values.js";
import { onPreparedDynamicLane, type LaneResolver } from "./function-object-lowering.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "./nodes.js";
import { JS_TAG_IDS } from "./runtime/js-tag-domain.js";
import { irFunctionBodyReturnsValue } from "./select.js";
import { hasStaticModifier } from "../shared/class-syntax.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });
const EXTERNREF: IrType = irVal({ kind: "externref" });

/** §10.2.8 DefineMethodProperty's descriptor: writable and configurable, not enumerable. */
const METHOD_DESCRIPTOR = FULL_DATA_DESCRIPTOR & ~DESCRIPTOR_WORD.enumerable;

/**
 * A class member whose code is a unit of its own here: a method or the constructor, with a body. The other members
 * with code (accessors, field initializers, static blocks) are refused at select until their own step.
 */
export type ClassMemberDeclaration = ts.MethodDeclaration | ts.ConstructorDeclaration;

export function isClassMemberDeclaration(node: ts.Node | undefined): node is ClassMemberDeclaration {
  return (
    node !== undefined &&
    (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) &&
    node.body !== undefined &&
    ts.isClassLike(node.parent)
  );
}

/**
 * A member unit's contract: each parameter the dynamic value, and the result too where the body returns a value
 * (a constructor's object result replaces the new object, `dynamicConstruct`), else none: the trampoline answers
 * `undefined`. (#7844) A constructor that reads `new.target` leads with it (`newTargetContract`).
 */
export function classMemberContract(member: ClassMemberDeclaration, lane: boolean): IrDirectCallSignature {
  return {
    params: member.parameters.map(() => DYNAMIC),
    returnType: irFunctionBodyReturnsValue(member.body!) ? DYNAMIC : null,
    ...newTargetContract(member, lane),
  };
}

/** The resolver's answers a class value is made from. */
export interface ClassValueResolver {
  /** (#7840) What the function object of a class (its constructor) or of a class method calls. */
  sourceCallableUnit?(declaration: ts.ClassLikeDeclaration | ts.MethodDeclaration): SourceCallableUnit;
  /** (#7842) The home of a class declaration's binding, if it has one (`declarationsReadAsValues`). */
  classBindingHome?(declaration: ts.ClassDeclaration): ModuleBindingGlobal | undefined;
}

/** The slice of the lowering context a class value is made in. */
export interface ClassValueHost extends FunctionValueHost {
  readonly resolver?: NonNullable<FunctionValueHost["resolver"]> & ClassValueResolver & LaneResolver;
}

/**
 * The class's value: its constructor's function object, which then gets each method in source order (§15.7.14 step
 * 29, ClassElementEvaluation of each element): (#7841) a static one on the class itself, any other on its `prototype`.
 */
export function emitClassValue(cx: ClassValueHost, node: ts.ClassLikeDeclaration): IrValueId {
  const unitOf = cx.resolver!.sourceCallableUnit!;
  const b = cx.builder;
  const classValue = emitSourceCallableObject(cx, unitOf(node));
  const prototype = b.emitCoerceToExternref(
    b.emitDynMemberGet(classValue, b.emitBox(b.emitStringConst("prototype"), irDynamic(JS_TAG_IDS.String))),
  );
  const classObject = b.emitCoerceToExternref(classValue);
  for (const member of node.members) {
    if (!isClassMemberDeclaration(member) || ts.isConstructorDeclaration(member)) continue;
    const method = emitSourceCallableObject(cx, unitOf(member));
    const home = hasStaticModifier(member)
      ? { define: "js.object.define-function-data", target: classObject, result: EXTERNREF }
      : { define: "js.object.define-data", target: prototype, result: null };
    b.emitCall(
      irIntrinsicFuncRef(home.define),
      [
        home.target,
        b.emitCoerceToExternref(b.emitStringConst(propertyKeyFunctionName(member.name)!)),
        b.emitCoerceToExternref(method),
        b.emitConst({ kind: "f64", value: METHOD_DESCRIPTOR }, irVal({ kind: "f64" })),
      ],
      home.result,
    );
  }
  return classValue;
}

/**
 * A top-level class statement on the Prepared lane (BindingClassDeclarationEvaluation, §15.7.15): the class's value,
 * then the initialization of its binding's home, where a read of the binding has one (`declarationsReadAsValues`).
 * Any other class statement keeps its lowering: off the lane the ordinary pipeline's class arms, on it the refusal of
 * a nested class that takes part in the value path (`prepared-class-refusals.ts`).
 */
export function lowerClassDeclaration(statement: ts.ClassDeclaration, cx: ClassValueHost): boolean {
  if (!onPreparedDynamicLane(cx.resolver) || !ts.isSourceFile(statement.parent)) return false;
  const value = emitClassValue(cx, statement);
  const home = cx.resolver!.classBindingHome?.(statement);
  if (home) cx.builder.emitGlobalSet(home.globalRef, value);
  return true;
}
