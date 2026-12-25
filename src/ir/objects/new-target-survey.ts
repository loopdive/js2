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
 * The realm constructor whose objects `node` may make with another prototype, by the spelling of its
 * {@link newTargetCallee}: `Map`, `primordials.Map`.
 */
function newTargetConstructor(node: ts.Node): NamedConstructor | undefined {
  const callee = newTargetCallee(node);
  const access = callee && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee));
  const name = access ? memberKeyOf(callee) : callee;
  const builtin = name && isNameOrText(name) ? realmConstructorId(name.text) : undefined;
  if (builtin === undefined || !isNamedConstructor(builtin)) return undefined;
  return ts.isCallExpression(node) && !isServedTarget(builtin) ? undefined : builtin;
}

/** `Reflect.construct(RegExp, …)` and a proxy's of it are not served (`constructBuiltin`). */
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

/** (#9040) Whether `node` is a class whose heritage is a parameter of a function around it: `(Base) => class extends Base {}`. */
function extendsParameter(node: ts.Node): boolean {
  const callee = ts.isClassLike(node) ? classHeritage(node) : undefined;
  if (!callee || !ts.isIdentifier(callee)) return false;
  const declares = (scope: ts.Node) =>
    ts.isFunctionLike(scope) && scope.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === callee.text);
  return ts.findAncestor(node.parent, declares) !== undefined;
}

/**
 * (#8441, #8593) The realm constructors that make objects with another prototype. (#8976) The callee may be a binding or
 * a property that holds the built-in under its own name (Node: `const { Map } = primordials`), so its name counts where
 * the program reads that global anywhere, or (#8983) reads it off the global object `byName`. Each built-in that the
 * program reads as a value may be (#9040) a parameter that a class extends, and (#9280) the target of a proxy or of a
 * `Reflect.construct` under another name, or (#9097) of a bound function. Any other is the run-time abort.
 */
export function newTargetSurvey(byName: readonly RealmConstructor[]) {
  const targets = new Set<NamedConstructor>();
  const read = new Set(byName);
  const values = new Set(byName.filter(isNamedConstructor));
  let anyHeritage = false;
  let anyTarget = false;
  return {
    /** `global` is the realm constructor that `node` reads, `asValue` whether its value goes anywhere. */
    note(node: ts.Node, global: RealmConstructor | undefined, asValue: boolean) {
      const target = newTargetConstructor(node);
      if (target !== undefined) targets.add(target);
      anyHeritage ||= extendsParameter(node);
      const reflected = target === undefined ? reflectConstructTarget(node) : undefined;
      anyTarget ||= (reflected && mayBeBuiltin(reflected)) || (global?.family === "proxy" && mayProxyBuiltin(node));
      if (global === undefined) return;
      read.add(global);
      if (asValue && isNamedConstructor(global)) values.add(global);
    },
    held(bindsFunctions: boolean): Pick<ProgramObjects, "newTargetConstructors"> {
      const named = [...targets].filter((ctor) => read.has(ctor));
      const held = [...values].filter((ctor) => anyHeritage || ((anyTarget || bindsFunctions) && isServedTarget(ctor)));
      const newTargetConstructors = new Set([...named, ...held]);
      return newTargetConstructors.size > 0 ? { newTargetConstructors } : {};
    },
  };
}
