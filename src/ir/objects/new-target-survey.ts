// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm constructors that a program runs with a newTarget of its own (`dynamic-builtin-construction.ts`). */
import { classHeritage } from "../../shared/class-syntax.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import {
  type NamedConstructor,
  isNamedConstructor,
  type RealmConstructor,
  realmConstructorId,
} from "../program/builtin-prototype-keys.js";
import type { ProgramObjects } from "../program/dynamic-value-kinds.js";
import { hasSpreadArgument } from "../functions/counted-arguments.js";
import { isNameOrText, memberKeyOf } from "./key-values.js";
import { literalFieldName } from "./literal-field-name.js";

/** (#8593) The arguments of `node`, where it is spelled `Reflect.construct(target, list, newTarget)`. */
function reflectConstructArguments(node: ts.Node): readonly ts.Expression[] | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = skipOuterExpressions(node.expression);
  if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return undefined;
  const object = skipOuterExpressions(callee.expression);
  const isReflect = ts.isIdentifier(object) && object.text === "Reflect";
  return isReflect && literalFieldName(callee) === "construct" ? node.arguments : undefined;
}

/** What `node` constructs over a list of arguments: that target, or the callee of `new C(...list)`. */
const listConstructTarget = (node: ts.Node): ts.Expression | undefined =>
  ts.isNewExpression(node) && hasSpreadArgument(node) ? node.expression : reflectConstructArguments(node)?.[0];

/** (#9567) Whether `node` is a `Reflect.construct` whose newTarget may be a built-in. */
export function mayReflectNewTarget(node: ts.Node): boolean {
  const newTarget = reflectConstructArguments(node)?.[2];
  return newTarget !== undefined && mayBeBuiltin(newTarget);
}

/** The constructor `node` runs with a newTarget of its own: (#8441) a class heritage, by `super`, or (#8593) a list's. */
export const newTargetCallee = (node: ts.Node): ts.Expression | undefined =>
  ts.isClassLike(node) ? classHeritage(node) : listConstructTarget(node);

/**
 * The realm constructor whose objects `node` may make with another prototype, by the spelling of its
 * {@link newTargetCallee}: `Map`, `primordials.Map`.
 */
function newTargetConstructor(node: ts.Node): NamedConstructor | undefined {
  const callee = newTargetCallee(node);
  const access = callee && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee));
  const name = access ? memberKeyOf(callee) : callee;
  const builtin = name && isNameOrText(name) ? realmConstructorId(name.text) : undefined;
  if (builtin === undefined || !isNamedConstructor(builtin)) return undefined;
  return !ts.isClassLike(node) && !isServedTarget(builtin) ? undefined : builtin;
}

/** `Reflect.construct(RegExp, …)`, `new RegExp(...list)` and a proxy's of it are not served (`constructBuiltin`). */
const isServedTarget = ({ family }: RealmConstructor): boolean => family !== "regexp";

/** Whether `value` may be a built-in: it is no function, class or object that it creates itself. */
function mayBeBuiltin(value: ts.Expression): boolean {
  const created = skipOuterExpressions(value);
  return !(
    ts.isFunctionLike(created) ||
    ts.isClassLike(created) ||
    ts.isObjectLiteralExpression(created) ||
    ts.isArrayLiteralExpression(created)
  );
}

/** (#9280) Whether `proxy`, a read of the global `Proxy`, may make a proxy of a built-in. */
function mayProxyBuiltin(proxy: ts.Node): boolean {
  const site = proxy.parent;
  const target = ts.isNewExpression(site) && site.expression === proxy ? site.arguments?.[0] : undefined;
  return target === undefined || mayBeBuiltin(target);
}

/** (#9040) Whether the class `node` extends a parameter of a function around it: `(Base) => class extends Base {}`. */
function namesParameter(node: ts.Node, heritage: ts.Identifier): boolean {
  const declares = (scope: ts.Node) =>
    ts.isFunctionLike(scope) &&
    scope.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === heritage.text);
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
 * the program reads that global anywhere, or (#8983) reads it off the global object `byName`. Each built-in that the
 * program reads as a value may be (#9040) a parameter that a class extends, (#9202) a variable of a list's elements that
 * one extends, and (#9280) the target of a proxy or of a `Reflect.construct` under another name, or (#9097) of a bound
 * function. A list's variable is known by its name in any scope, which can only hold more constructors. Any other is the
 * run-time abort.
 */
export function newTargetSurvey(byName: readonly RealmConstructor[]) {
  const targets = new Set<NamedConstructor>();
  const read = new Set(byName);
  const values = new Set(byName.filter(isNamedConstructor));
  const listElements = new Set<string>();
  const heritageNames = new Set<string>();
  let anyHeritage = false;
  let anyReflected = false;
  let anyProxied = false;
  /** Each constructor that a parameter, a list's variable or a {@link listConstructTarget} may hold. */
  const unnamed = (): readonly NamedConstructor[] => {
    const extended = anyHeritage || [...heritageNames].some((name) => listElements.has(name));
    return [...values].filter((ctor) => extended || (anyReflected && isServedTarget(ctor)));
  };
  return {
    /** `global` is the realm constructor that `node` reads, `asValue` whether its value goes anywhere. */
    note(node: ts.Node, global: RealmConstructor | undefined, asValue: boolean) {
      const target = newTargetConstructor(node);
      if (target !== undefined) targets.add(target);
      const heritage = ts.isClassLike(node) ? classHeritage(node) : undefined;
      if (heritage && ts.isIdentifier(heritage)) {
        heritageNames.add(heritage.text);
        anyHeritage ||= namesParameter(node, heritage);
      }
      const element = listElementName(node);
      if (element !== undefined) listElements.add(element);
      const reflected = target === undefined ? listConstructTarget(node) : undefined;
      anyReflected ||= reflected !== undefined && mayBeBuiltin(reflected);
      anyProxied ||= global?.family === "proxy" && mayProxyBuiltin(node);
      if (global === undefined) return;
      read.add(global);
      if (asValue && isNamedConstructor(global)) values.add(global);
    },
    unnamed,
    held(bindsFunctions: boolean): Pick<ProgramObjects, "newTargetConstructors"> {
      const named = [...targets].filter((ctor) => read.has(ctor));
      const passedOn = anyProxied || bindsFunctions ? [...values].filter(isServedTarget) : [];
      const newTargetConstructors = new Set([...named, ...unnamed(), ...passedOn]);
      return newTargetConstructors.size > 0 ? { newTargetConstructors } : {};
    },
  };
}
