// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which realm constructors a Prepared program may construct or call through a value of its own (`programObjects`).
import { ts } from "../../ts-api.js";
import { ARRAY_CALLBACK_METHODS, isInertIntrinsicUse } from "../../shared/intrinsic-prototype-writes.js";
import { BUILTIN_RUNG_NAMES, VALUE_CONSTRUCTORS, type RealmConstructor } from "../program/builtin-prototype-keys.js";
import { aliasOf, constructedCallees, type RealmRead, type RealmReader } from "./source-constructed-callees.js";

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

/**
 * (#8142, #8654) The realm constructors the source reads as values, where it also constructs a callee that may be any of
 * them ({@link constructedCallees}): by `new u()` or by `Reflect.construct` without a newTarget. Any other holds only
 * those the source itself shows called or constructed: by the read ({@link callsIndirectly}) or by the name it gives one
 * (`var E = Error; E(m)`). A wrapper and `Object` have their own conditions (`programObjects`), and a class heritage is
 * constructed by `super`.
 */
export function heldConstructorSurvey(sourceFiles: readonly ts.SourceFile[], realmRead: RealmReader) {
  const read = new Set<RealmConstructor>();
  const called = new Set<RealmConstructor>();
  const aliased: { readonly ctor: RealmConstructor; readonly name: string }[] = [];
  const calledNames = new Set<string>();
  const callees = constructedCallees(sourceFiles, realmRead);
  /** A call `Reflect.construct(target, list)`; any other read of the function may be one. */
  const noteReflectConstruct = (reflect: ts.Identifier, member: string | undefined) => {
    const call = reflect.parent.parent;
    if (member === undefined || !ts.isCallExpression(call) || call.expression !== reflect.parent) callees.addUnknown();
    else if (call.arguments.length === 2) callees.add(call.arguments[0]!);
  };
  const aliasesIn = (names: ReadonlySet<string>) =>
    aliased.filter(({ name }) => names.has(name)).map(({ ctor }) => ctor);
  return {
    note(node: ts.Node, realm: RealmRead | undefined) {
      callees.note(node);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calledNames.add(node.expression.text);
      if (!ts.isIdentifier(node)) return;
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
      const isAny = callees.mayBeAny();
      const constructed = isAny ? [...read] : aliasesIn(callees.constructed);
      const held = isAny ? constructed : [...called, ...aliasesIn(calledNames), ...constructed];
      for (const { name } of held) values.add(name);
      return constructed.some(({ family }) => family === "collection");
    },
  };
}
