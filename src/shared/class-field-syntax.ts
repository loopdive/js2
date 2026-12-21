// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) Pure syntactic classifiers of a class's fields and of the constructor unit that defines its instance
 * fields, shared by the IR's class values (`ir/classes/class-fields.ts`) and the front end's unit scans.
 *
 * A class with an instance field and no `constructor` has its implicit constructor as that unit (`classFieldUnits`,
 * `ir/identity.ts`), keyed by the class node and lowered from {@link implicitConstructor}.
 */
import { ts } from "../ts-api.js";
import { findConstructorImplementation } from "./class-syntax.js";

export const isStaticElement = (member: ts.ClassElement): boolean =>
  (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0;

/** The class's fields of one placement, in source order. */
export function classFields(node: ts.ClassLikeDeclaration, placement: "static" | "instance"): ts.PropertyDeclaration[] {
  return node.members.filter(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) && isStaticElement(member) === (placement === "static"),
  );
}

/**
 * An instance field its class's constructor unit has code for. A private field without an initializer has none: it
 * defines nothing a program observes while a class with a private name is refused where it is read.
 */
export const isInstanceFieldDefinition = (member: ts.ClassElement): member is ts.PropertyDeclaration =>
  ts.isPropertyDeclaration(member) &&
  !isStaticElement(member) &&
  (member.initializer !== undefined || !ts.isPrivateIdentifier(member.name));

const implicitConstructors = new WeakMap<ts.ClassLikeDeclaration, ts.ConstructorDeclaration>();
const implicitConstructorClasses = new WeakMap<ts.Node, ts.ClassLikeDeclaration>();

/**
 * The function a class's implicit constructor unit is lowered from: no parameter and an empty body, the one node of
 * its class. It has no parent: it is no derived constructor (the trampoline runs `super(...args)`), and no source
 * position is its own.
 */
export function implicitConstructor(node: ts.ClassLikeDeclaration): ts.ConstructorDeclaration {
  let synthetic = implicitConstructors.get(node);
  if (!synthetic) {
    synthetic = ts.factory.createConstructorDeclaration(undefined, [], ts.factory.createBlock([]));
    implicitConstructors.set(node, synthetic);
    implicitConstructorClasses.set(synthetic, node);
  }
  return synthetic;
}

/** Whether `fn` is a class's {@link implicitConstructor}. */
export const isImplicitConstructor = (fn: ts.Node): fn is ts.ConstructorDeclaration =>
  implicitConstructorClasses.has(fn);

/** The class `fn` is the implicit constructor of ({@link implicitConstructor}). */
export const implicitConstructorClass = (fn: ts.Node): ts.ClassLikeDeclaration | undefined =>
  implicitConstructorClasses.get(fn);

/** A class whose implicit constructor is a unit: one with an instance field and no `constructor` (`classFieldUnits`). */
export const hasImplicitConstructorUnit = (node: ts.Node): node is ts.ClassLikeDeclaration =>
  ts.isClassLike(node) && !findConstructorImplementation(node) && node.members.some(isInstanceFieldDefinition);

/** The declaration a class's constructor unit is keyed by: its `constructor`, or the class itself (its implicit one). */
export const constructorUnitDeclaration = (node: ts.ClassLikeDeclaration): ts.Node =>
  findConstructorImplementation(node) ?? node;

/** The class whose instance fields the constructor `fn`'s unit defines; none where it has no instance field. */
export function instanceFieldClass(fn: ts.Node): ts.ClassLikeDeclaration | undefined {
  const node =
    implicitConstructorClass(fn) ??
    (ts.isConstructorDeclaration(fn) && fn.parent && ts.isClassLike(fn.parent) && !isStaticElement(fn)
      ? fn.parent
      : undefined);
  return node?.members.some(isInstanceFieldDefinition) ? node : undefined;
}

/**
 * The nodes a unit's code is: a script's statements, or a function, with the instance field initializers its class's
 * constructor unit runs. An implicit constructor's code is those initializers alone.
 */
export function unitCodeRoots(code: ts.FunctionLikeDeclaration | readonly ts.Statement[]): readonly ts.Node[] {
  if (!("kind" in code)) return code;
  const node = instanceFieldClass(code);
  const initializers = node ? classFields(node, "instance").flatMap((field) => field.initializer ?? []) : [];
  return implicitConstructorClass(code) ? initializers : [code, ...initializers];
}
