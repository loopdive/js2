// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The well-known symbols whose property the source reads (`ProgramObjects.symbolKeys`): spelled, or by its syntax. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ARRAY_UNSCOPABLES } from "../../shared/contracts/array-unscopables.js";
import { isInWithBody, isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { wellKnownSymbolNamed, type WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import { ts } from "../../ts-api.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { holdsDisposableStacks, type ProgramObjects } from "../program/dynamic-value-kinds.js";
import type { MemberAccess } from "./inherited-member-reads.js";

/** The name a member access spells: the `m` of `x.m` or `x["m"]`. */
export const memberName = (access: MemberAccess): string | undefined => {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  return ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined;
};

/** The member of the identifier `Symbol` that `node` reads by its name. */
export const symbolMember = (node: ts.Node): string | undefined => {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const owner = skipOuterExpressions(node.expression);
  return ts.isIdentifier(owner) && owner.text === "Symbol" ? memberName(node) : undefined;
};

/** The well-known symbol `node` reads off the name `Symbol`. */
export const wellKnownSymbolRead = (node: ts.Node): WellKnownSymbolName | undefined => {
  const member = symbolMember(node);
  return member === undefined ? undefined : wellKnownSymbolNamed(member);
};

/** (#8591) Whether `node` declares resources, whose disposal calls the method it reads by a well-known symbol. */
export const disposes = (node: ts.Node): boolean =>
  ts.isVariableDeclarationList(node) && isResourceDeclarationList(node);

/**
 * (#9759) Whether HasBinding of `node`'s name asks an array's @@unscopables object (§9.1.1.2.1): the name is in a `with`
 * body and one that Array.prototype[@@unscopables] lists, so the program needs symbol keys without spelling `Symbol`.
 */
export const asksArrayUnscopables = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && ARRAY_UNSCOPABLES.includes(node.text) && isInWithBody(node, true);

const DISPOSAL_SYMBOLS = ["dispose", "asyncDispose"] as const;

/** The well-known symbols whose property `node` reads: by name, by HasBinding of a `with`, or to dispose a resource. */
export function wellKnownSymbolsRead(node: ts.Node): readonly WellKnownSymbolName[] {
  if (ts.isWithStatement(node)) return ["unscopables"];
  if (disposes(node)) return DISPOSAL_SYMBOLS;
  const name = wellKnownSymbolRead(node);
  return name === undefined ? [] : [name];
}

/** (#8791) A disposable stack reads the disposal symbols too, and the disposer of an iterator calls its `return`. */
export function reserveIteratorDisposers(
  realmFamilies: ReadonlySet<RealmFamily>,
  symbolKeys: Set<WellKnownSymbolName>,
  methodValues: Set<string>,
): void {
  if (holdsDisposableStacks(realmFamilies)) for (const name of DISPOSAL_SYMBOLS) symbolKeys.add(name);
  if (DISPOSAL_SYMBOLS.some((name) => symbolKeys.has(name))) methodValues.add("return");
}

/** `ProgramObjects.symbolKeys`: (#8323) the conversion of an object reads @@toPrimitive (§7.1.1), which a Date has. */
export function symbolKeyFacts(
  spelled: ReadonlySet<WellKnownSymbolName>,
  convertsDates: boolean,
): Pick<ProgramObjects, "symbolKeys"> {
  const symbolKeys = convertsDates ? new Set([...spelled, "toPrimitive" as const]) : spelled;
  return symbolKeys.size > 0 ? { symbolKeys } : {};
}
