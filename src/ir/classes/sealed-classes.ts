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

/** The code of a function object with the text `node`: for a class its constructor, or none where it spells none. */
export const codeOf = (node: ts.Node): ts.FunctionLikeDeclaration | undefined =>
  api.isClassLike(node) ? findConstructorImplementation(node) : (node as ts.FunctionLikeDeclaration);

export const isPlainClass = (node: ts.Node): node is ts.ClassDeclaration =>
  isTopLevelClass(node) &&
  !classHeritage(node) &&
  findConstructorImplementation(node) !== undefined &&
  node.members.every(isPlainMember);

const isPlainMember = (member: ts.ClassElement): boolean => {
  if (api.isSemicolonClassElement(member)) return true;
  if (!api.isConstructorDeclaration(member) && !api.isMethodDeclaration(member)) return false;
  const isNamed = !member.name || (!api.isComputedPropertyName(member.name) && !api.isPrivateIdentifier(member.name));
  return isNamed && !usesSuperProperty(member);
};
