// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm constructors that a program runs with a newTarget of its own (`dynamic-builtin-construction.ts`). */
import { classHeritage } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import {
  type HeritageConstructor,
  isHeritageConstructor,
  type RealmConstructor,
  realmConstructorId,
} from "../program/builtin-prototype-keys.js";
import type { ProgramObjects } from "../program/dynamic-value-kinds.js";
import { isNameOrText, memberKeyOf } from "./key-values.js";

/** (#8593) The target `node` names, where it is spelled `Reflect.construct(target, …)`. */
function reflectConstructTarget(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const { expression, name } = node.expression;
  return ts.isIdentifier(expression) && expression.text === "Reflect" && name.text === "construct"
    ? node.arguments[0]
    : undefined;
}

/** The constructor `node` runs with a newTarget of its own: (#8441) a class heritage, by `super`, or (#8593) that target. */
export const newTargetCallee = (node: ts.Node): ts.Expression | undefined =>
  ts.isClassLike(node) ? classHeritage(node) : reflectConstructTarget(node);

/**
 * The realm constructor whose objects `node` may make with another prototype, by the spelling of its `callee`: `Map`,
 * `primordials.Map`. `Reflect.construct(RegExp, …)` is not served.
 */
function newTargetConstructor(node: ts.Node, callee: ts.Expression): HeritageConstructor | undefined {
  const access = ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee);
  const name = access ? memberKeyOf(callee) : callee;
  const builtin = name && isNameOrText(name) ? realmConstructorId(name.text) : undefined;
  if (builtin === undefined || !isHeritageConstructor(builtin)) return undefined;
  return builtin.family === "regexp" && ts.isCallExpression(node) ? undefined : builtin;
}

/** (#9040) Whether `callee` names a parameter of a function around `node`: `(Base) => class extends Base {}`. */
function namesParameter(node: ts.Node, callee: ts.Identifier): boolean {
  const declares = (scope: ts.Node) =>
    ts.isFunctionLike(scope) && scope.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === callee.text);
  return ts.findAncestor(node.parent, declares) !== undefined;
}

/**
 * The variable to which `node` gives an element of a list: `var C = list[i]`, `C = list[i]`, `for (const C of list)`. A
 * key written out (`list["Map"]`) is a member's name.
 */
function listElementName(node: ts.Node): string | undefined {
  const isElement = (value: ts.Expression | undefined): boolean =>
    value !== undefined && ts.isElementAccessExpression(value) && memberKeyOf(value) === undefined;
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
    return isElement(node.initializer) || ts.isForOfStatement(node.parent.parent) ? node.name.text : undefined;
  return ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && isElement(node.right)
    ? node.left.text
    : undefined;
}

/**
 * (#8441, #8593) The realm constructors that make objects with another prototype. (#8976) The callee may be a binding or
 * a property that holds the built-in under its own name (Node: `const { Map } = primordials`), so its name counts where
 * the program reads that global anywhere, or (#8983) reads it off the global object `byName`. (#9040) Where a parameter
 * or (#9202) a variable of a list's elements is the callee, each built-in that the program reads as a value may be it;
 * such a variable is known by its name in any scope, which can only hold more constructors. Under another name still,
 * the construction is the run-time abort.
 */
export function newTargetSurvey(byName: readonly RealmConstructor[]) {
  const targets = new Set<HeritageConstructor>();
  const read = new Set(byName);
  const values = new Set(byName.filter(isHeritageConstructor));
  const listElements = new Set<string>();
  const callees = new Set<string>();
  let anyValue = false;
  const noteCallee = (node: ts.Node, callee: ts.Expression): void => {
    const target = newTargetConstructor(node, callee);
    if (target !== undefined) targets.add(target);
    if (!ts.isIdentifier(callee)) return;
    callees.add(callee.text);
    anyValue ||= namesParameter(node, callee);
  };
  /** The constructors that count because a parameter or a list's variable may hold them. */
  const unnamed = (): ReadonlySet<HeritageConstructor> =>
    anyValue || [...callees].some((name) => listElements.has(name)) ? values : new Set();
  return {
    /** `global` is the realm constructor that `node` reads, `asValue` whether its value goes anywhere. */
    note(node: ts.Node, global: RealmConstructor | undefined, asValue: boolean) {
      const callee = newTargetCallee(node);
      if (callee) noteCallee(node, callee);
      const element = listElementName(node);
      if (element !== undefined) listElements.add(element);
      if (global === undefined) return;
      read.add(global);
      if (asValue && isHeritageConstructor(global)) values.add(global);
    },
    unnamed,
    held(): Pick<ProgramObjects, "newTargetConstructors"> {
      const named = [...targets].filter((ctor) => read.has(ctor));
      const newTargetConstructors = new Set([...named, ...unnamed()]);
      return newTargetConstructors.size > 0 ? { newTargetConstructors } : {};
    },
  };
}
