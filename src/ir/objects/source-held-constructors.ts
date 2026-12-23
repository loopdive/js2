// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which realm constructors a Prepared program may construct or call through a value of its own (`programObjects`).
import { ts } from "../../ts-api.js";
import {
  isBindingSiteName,
  isNonReferenceName,
  isPlainAssignmentTarget,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ARRAY_CALLBACK_METHODS, isInertIntrinsicUse } from "../../shared/intrinsic-prototype-writes.js";
import {
  BUILTIN_RUNG_NAMES,
  VALUE_CONSTRUCTORS,
  type RealmConstructor,
  type RealmObject,
} from "../program/builtin-prototype-keys.js";

/** What an identifier reads of the realm: a constructor or a plain object, and the member read off it. */
export interface RealmRead {
  readonly ctor?: RealmConstructor;
  readonly object?: RealmObject;
  readonly member?: string;
}

const isCallMember = (member: string | undefined): boolean => BUILTIN_RUNG_NAMES.call.some((name) => name === member);

/**
 * How a read of a realm constructor obtains an object of it: (#7561) `new X(…)` and `X.prototype` do; (#8142) so
 * does `X` read as a value (`[].map(String)`), which is also called or constructed through that value. (#8659) Either
 * use reaches the prototype of BigInt and Symbol, whose objects no `new` makes.
 */
export function constructorUse(node: ts.Identifier, member: string | undefined): "value" | "object" | undefined {
  if (!isInertIntrinsicUse(node) || isCallMember(member)) return "value";
  const access = node.parent;
  return (ts.isNewExpression(access) && access.expression === node) || member === "prototype" ? "object" : undefined;
}

/** Whether the read itself calls `X` without naming it as the callee: `X.apply(…)`, `list.map(X)`. */
function callsIndirectly(node: ts.Identifier, member: string | undefined): boolean {
  if (isCallMember(member)) return true;
  const site = node.parent;
  return (
    ts.isCallExpression(site) &&
    site.arguments[0] === node &&
    ts.isPropertyAccessExpression(site.expression) &&
    ARRAY_CALLBACK_METHODS.has(site.expression.name.text)
  );
}

/** The name a declaration or an assignment gives the value read at `node` (`var E = Error`). */
function aliasOf({ parent }: ts.Identifier): string | undefined {
  const target = ts.isVariableDeclaration(parent)
    ? parent.name
    : ts.isBinaryExpression(parent) && isPlainAssignmentTarget(parent.left)
      ? parent.left
      : undefined;
  return target && ts.isIdentifier(target) ? target.text : undefined;
}

const isSourceFunction = (value: ts.Node): boolean =>
  ts.isFunctionExpression(value) ||
  ts.isFunctionDeclaration(value) ||
  ts.isArrowFunction(value) ||
  ts.isClassLike(value);

/** What `node` binds or assigns a value to: that value, or `node` itself for a value the source does not spell there. */
function storedValue(node: ts.Identifier): ts.Node | undefined {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && parent.name === node) {
    const isLoopOrCatch = ts.isCatchClause(parent.parent) || !ts.isVariableStatement(parent.parent.parent);
    return parent.initializer ?? (isLoopOrCatch ? node : undefined);
  }
  if (isBindingSiteName(node)) return parent;
  if (isPlainAssignmentTarget(node)) return (outermostParenthesized(node).parent as ts.BinaryExpression).right;
  return !isNonReferenceName(node) && occurrenceIsWriteTarget(node) ? node : undefined;
}

/** The names the program gives a value, by whether it is always a function the source writes. Scopes are not told apart. */
function sourceFunctionNames() {
  const functions = new Set<string>();
  const others = new Set<string>();
  return {
    note(node: ts.Identifier) {
      const value = storedValue(node);
      if (value !== undefined)
        (isSourceFunction(skipOuterExpressions(value as ts.Expression)) ? functions : others).add(node.text);
    },
    has: (name: string): boolean => functions.has(name) && !others.has(name),
  };
}

/**
 * (#8142, #8654) The realm constructors the source reads as values, where it also constructs through a value: `new u()`
 * of a callee that is neither a realm constructor's name nor a source function's, or `Reflect.construct` without a
 * newTarget. Any other holds only those the source itself shows called: by the read ({@link callsIndirectly}) or by the
 * name it gives one (`var E = Error; E(m)`). A wrapper and `Object` have their own conditions (`programObjects`), and a
 * class heritage is constructed by `super`.
 */
export function heldConstructorSurvey(realmRead: (node: ts.Identifier) => RealmRead | undefined) {
  const read = new Set<RealmConstructor>();
  const called = new Set<RealmConstructor>();
  const aliased: { readonly ctor: RealmConstructor; readonly name: string }[] = [];
  const calledNames = new Set<string>();
  const constructedNames = new Set<string>();
  const names = sourceFunctionNames();
  let constructs = false;
  const noteConstructed = (target: ts.Expression) => {
    const callee = skipOuterExpressions(target);
    if (!ts.isIdentifier(callee)) constructs ||= !isSourceFunction(callee);
    else if (realmRead(callee)?.ctor === undefined) constructedNames.add(callee.text);
  };
  /** A call `Reflect.construct(target, list)`; any other read of the function may be one. */
  const noteReflectConstruct = (reflect: ts.Identifier, member: string | undefined) => {
    const call = reflect.parent.parent;
    if (member === undefined || !ts.isCallExpression(call) || call.expression !== reflect.parent) constructs = true;
    else if (call.arguments.length === 2) noteConstructed(call.arguments[0]!);
  };
  return {
    note(node: ts.Node, realm: RealmRead | undefined) {
      if (ts.isNewExpression(node)) noteConstructed(node.expression);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calledNames.add(node.expression.text);
      if (!ts.isIdentifier(node)) return;
      names.note(node);
      const { ctor, object, member } = realm ?? {};
      if (object?.family === "reflect" && (member === undefined || member === "construct"))
        noteReflectConstruct(node, member);
      if (ctor === undefined || !VALUE_CONSTRUCTORS.includes(ctor)) return;
      if (ctor.family === "wrapper" || ctor.family === "object" || ts.isExpressionWithTypeArguments(node.parent))
        return;
      if (constructorUse(node, member) === "value") read.add(ctor);
      if (callsIndirectly(node, member)) called.add(ctor);
      const name = aliasOf(node);
      if (name !== undefined) aliased.push({ ctor, name });
    },
    /** Adds the names of those held to `values`; answers whether `new` through one iterates its argument. */
    reserve(values: Set<string>): boolean {
      constructs ||= [...constructedNames].some((name) => !names.has(name));
      for (const { ctor, name } of aliased) if (calledNames.has(name)) called.add(ctor);
      const held = [...(constructs ? read : called)];
      for (const { name } of held) values.add(name);
      return constructs && held.some(({ family }) => family === "collection");
    },
  };
}
