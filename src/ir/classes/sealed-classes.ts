// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9425) The classes whose instances can be structs as those of a constructor function: a constructor and methods, all
 * of whose code is units of the inventory. Each other element (a field, an accessor, a private or a computed name, a
 * static block, `extends`, `super`) runs code or keeps state that a sealed instance has no place for. Decorators and
 * parameter properties do not get here: the Prepared path refuses them (`prepared-class-refusals.ts`).
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { classHeritage, findConstructorImplementation, isTopLevelClass } from "../../shared/class-syntax.js";
import { usesSuperProperty } from "../objects/super-syntax.js";

/** The code that `new` runs for a function object with the text `maker`; none where a class spells no constructor. */
export const constructorCode = (maker: ts.Node): ts.Node | undefined =>
  api.isClassLike(maker) ? findConstructorImplementation(maker) : maker;

export const isPlainClass = (node: ts.Node): node is ts.ClassDeclaration =>
  isTopLevelClass(node) && !classHeritage(node) && node.members.every(isPlainMember);

const isPlainMember = (member: ts.ClassElement): boolean => {
  if (api.isSemicolonClassElement(member)) return true;
  if (!api.isConstructorDeclaration(member) && !api.isMethodDeclaration(member)) return false;
  const isNamed = !member.name || (!api.isComputedPropertyName(member.name) && !api.isPrivateIdentifier(member.name));
  return isNamed && !usesSuperProperty(member);
};
