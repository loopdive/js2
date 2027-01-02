// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) The calls that run one of a few known functions for certain: a method that every receiver finds on its
 * prototypes, where it stays for good, from before the first instance or (#9454) once the program stores it. (#9117) Also
 * a function that the program keeps at one place for good (`Vector.prototype.add(a, b)`, or (#9609) `check(node)`), from
 * the start or (#10736) once the program stores it, and both through `call`, or `apply` with the caller's own arguments.
 */
import { listUnder } from "../../shared/contracts/list-under.js";
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { onlyBuiltIn } from "../analysis/object-flow/only-built-in.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { objectsOf, present } from "../analysis/object-flow/known.js";
import { type AbstractObject, oneObject } from "../analysis/object-flow/objects.js";
import type { SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { silentValue } from "../analysis/object-flow/steady.js";
import { functionAround } from "./general-uses.js";
import type { Callables, SealedCallable } from "./sealed-callables.js";
import type { SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import type { SealedAccess } from "./sealed-facts.js";
import { type Access, isAccess } from "../analysis/object-flow/source-index.js";

/** The function that the instances of some of the receivers run. */
export interface SealedTarget {
  readonly receivers: readonly SealedConstructor[];
  readonly callable: SealedCallable;
}

/**
 * When the call finds no method and throws: never, or on the receivers that are in none of the targets, or (#9454) also
 * on the others, until the program has stored the method. Only the value that the call finds tells the last.
 */
export type MethodAbsence = "never" | "on others" | "until stored";

export interface SealedCall {
  /**
   * At least one, but for a `super(…)` whose parents have no code. Each receiver is in one of them, or finds undefined or
   * null under the key.
   */
  readonly targets: readonly SealedTarget[];
  readonly lacksMethod: MethodAbsence;
  /** The access of the method on its receiver, or undefined where the one target is found without a receiver. */
  readonly access: Access | undefined;
  /** (#10736) Where the program stores the one target, if that has no receiver and the call can come before the store. */
  readonly place?: ts.Expression;
  readonly mayBeNullish: boolean;
  /**
   * What the function gets as `this`: undefined where it does not look at it and nothing needs it evaluated, "own" for
   * that of the code around, which `super(…)` hands on.
   */
  readonly self: ts.Expression | "own" | undefined;
  /** The arguments, or "own" where the call hands on those of the function around it. */
  readonly args: readonly ts.Expression[] | "own";
  /** (#9530) What then runs on the same object: the fields of the class whose constructor calls `super(…)`. */
  readonly after?: SealedCallable;
}

type Form = Pick<SealedCall, "self" | "args"> & { readonly callee: ts.Expression; readonly isPlain: boolean };

export interface SealedInvocations {
  call(node: ts.CallExpression): SealedCall | undefined;
  /** What `+` runs for the operand where it is an instance (`sealed-addends.ts`). */
  addend(operand: ts.Expression): readonly SealedTarget[] | undefined;
}

/**
 * `accessAt`: what is known of a member access in the current context. `hasText`: whether `+` on the instance is a direct
 * call (`hasDirectText`).
 */
export function sealedInvocations(
  known: KnownTypes,
  { functionOf }: Pick<SealedLayouts, "functionOf">,
  constructors: SealedConstructors,
  accessAt: (node: Access) => SealedAccess | undefined,
  callables: Callables,
  hasText: (instance: AbstractObject) => boolean,
): SealedInvocations {
  /** Whether it is the `arguments` of the function around it, which is no arrow function's. */
  const isOwnArguments = (node: ts.Expression | undefined): boolean => {
    const fn = node && functionAround(node);
    if (!fn || !api.isIdentifier(node) || node.text !== "arguments") return false;
    if (api.findAncestor(node, api.isFunctionLike) !== fn) return false;
    const { types, open } = known.expression(node);
    return !open && types.size === 1 && types.has(known.flow.functions.activation(fn).all);
  };

  /** `f(…)`, `o.m(…)`, `m.call(self, …)` or `m.apply(self, arguments)`. A function that `f(…)` runs has no object as `this`. */
  const formOf = ({ expression: callee, arguments: args }: ts.CallExpression): Form | undefined => {
    if (api.isIdentifier(callee)) return { callee, self: undefined, args, isPlain: true };
    if (!isAccess(callee)) return undefined;
    const path = onlyBuiltIn(known.expression(callee));
    const [self, ...others] = args;
    const method = skipOuterExpressions(callee.expression);
    if (path === "Function.prototype.call") return { callee: method, self, args: others, isPlain: false };
    if (path === "Function.prototype.apply" && others.length === 1 && isOwnArguments(others[0]))
      return { callee: method, self, args: "own", isPlain: false };
    return { callee, self: callee.expression, args, isPlain: true };
  };

  /** What a call runs whose every receiver keeps its method, or nothing where one is not known. */
  const targetsOf = ({
    key,
    receivers,
    hasOtherReceivers,
  }: Pick<SealedAccess, "key" | "receivers" | "hasOtherReceivers">):
    | Pick<SealedCall, "targets" | "lacksMethod">
    | undefined => {
    if (hasOtherReceivers || !receivers.every(({ kept }) => kept.has(key))) return undefined;
    const byFunction = new Map<AbstractObject | "none" | undefined, SealedConstructor[]>();
    let isStoredLater = false;
    for (const maker of receivers) {
      const kept = maker.kept.get(key)!;
      const method = present(kept);
      const isNone = !kept.open && kept.types.size > 0 && method.types.size === 0;
      isStoredLater ||= !isNone && method.types.size < kept.types.size;
      const fn = isNone ? "none" : functionOf(method);
      listUnder(byFunction, fn, maker);
    }
    const hasOthers = byFunction.delete("none");
    const lacksMethod = isStoredLater ? "until stored" : hasOthers ? "on others" : "never";
    const targets = [...byFunction].flatMap(([fn, makers]) => {
      const callable = fn && fn !== "none" && callables.of(fn);
      return callable ? [{ receivers: makers, callable }] : [];
    });
    // The last one is what all other receivers run, without a test. (#10795) Work is worth more tests than none.
    targets.sort((a, b) => Number(isEmpty(a.callable)) - Number(isEmpty(b.callable)));
    return targets.length > 0 && targets.length === byFunction.size ? { targets, lacksMethod } : undefined;
  };

  /** (#9150) `super(…)`, whose class keeps its parent. (#9530) Its fields have slots only where an instance is a struct. */
  const superCall = (node: ts.CallExpression): SealedCall | undefined => {
    const around = functionAround(node)!.parent as ts.ClassLikeDeclaration;
    if (!objectsOf(known.flow.functions.activation(around).self).some((made) => constructors.of(made)))
      return undefined;
    const made = known.flow.madeAt(around, "function");
    const callable = made && callables.ofParent(made);
    if (!callable) return undefined;
    return {
      targets: callable === "none" ? [] : [{ receivers: [], callable }],
      lacksMethod: "never",
      access: undefined,
      mayBeNullish: false,
      self: "own",
      args: node.arguments,
      after: callables.fieldsOf(around),
    };
  };

  const steadyCall = ({ callee, self, args, isPlain }: Form): SealedCall | undefined => {
    const value = silentValue(callee, known);
    const fn = value && oneObject(present(value));
    const callable = fn && functionOf({ types: new Set([fn]) }) && callables.of(fn);
    if (!callable) return undefined;
    const isStoredLater = !oneObject(value);
    // The holder of a method that is at its place for good has no effect to keep.
    const isNeeded = !isPlain || callable.self !== undefined;
    return {
      targets: [{ receivers: [], callable }],
      lacksMethod: isStoredLater ? "until stored" : "never",
      access: undefined,
      place: isStoredLater ? callee : undefined,
      mayBeNullish: false,
      self: isNeeded ? self : undefined,
      args,
    };
  };

  const methodCall = ({ callee, self, args }: Form): SealedCall | undefined => {
    if (!isAccess(callee) || callee.questionDotToken) return undefined;
    const access = accessAt(callee);
    const run = access && targetsOf(access);
    return run && { ...run, access: callee, mayBeNullish: access.mayBeNullish, self, args };
  };

  const callAt = (call: ts.CallExpression): SealedCall | undefined => {
    // The links behind a `?.` are lowered with their chain, which calls the function object.
    if (api.isOptionalChain(call) || call.arguments.some(api.isSpreadElement)) return undefined;
    if (call.expression.kind === api.SyntaxKind.SuperKeyword) return superCall(call);
    const form = formOf(call);
    if (!form) return undefined;
    const found = methodCall(form) ?? steadyCall(form);
    // `undefined.call(…)` throws before it evaluates its arguments.
    return form.isPlain || found?.lacksMethod === "never" ? found : undefined;
  };
  const addend = (operand: ts.Expression): readonly SealedTarget[] | undefined => {
    const instances = objectsOf(known.expression(operand)).filter(
      (object) => constructors.of(object) && hasText(object),
    );
    for (const instance of instances) constructors.reach(instance, "toString");
    const receivers = instances.map((instance) => constructors.of(instance)!);
    return targetsOf({ key: "toString", receivers, hasOtherReceivers: false })?.targets;
  };
  return { call: callAt, addend };
}

const isEmpty = ({ fn, before }: SealedCallable): boolean =>
  !before && !api.isClassLike(fn) && fn.body.statements.length === 0;
