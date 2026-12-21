// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The names the unit inventory (`identity.ts`) gives its records: a unit's display name, and the legacy match name a
 * class member's selected unit is found by in the legacy compiler's `funcMap`. Pure functions of the declaration.
 */
import { ts } from "../ts-api.js";
import { literalComputedInstanceMethodKey } from "./classes/class-method-names.js";

/**
 * (#3522 W1-A) The single spelling for a `PrivateIdentifier`-named class member,
 * on every naming path: `#secret` → `__priv_secret`.
 *
 * This is deliberately NOT a new convention. `resolveClassMemberName`
 * (`src/codegen/class-bodies.ts`) and the AST field re-derivation in
 * `buildIrClassShapes` (`src/codegen/index.ts`) already mint exactly this
 * string, and the legacy `ctx.funcMap` key a selected member has to match is
 * built from it. The helper exists so the naming sites that must agree — the
 * display / legacy-match name (`memberBaseName` below), the Phase-1 predicate
 * (`select.ts::phase1MemberName`) and the method-descriptor loop in
 * `buildIrClassShapes` — cannot drift apart; a mismatch between any two of them
 * surfaces as a preparation invariant rather than a clean demote.
 *
 * It lives in this leaf module rather than beside `phase1MemberName` for the
 * module graph: `select.ts` imports the inventory, while the reverse edge
 * would close a cycle through `dom-capability` / `propagate` / `type-evidence`.
 *
 * Minting it also closes a pre-existing collision the 2026-09-03 class census
 * recorded: `memberBaseName` returned `<computed>` for EVERY private member, so
 * two private methods in one class shared one legacy match name and one entry
 * in the selection set. Inert while both were refused; a silently lost body the
 * moment either is admitted.
 */
export function privateMemberMangledName(name: ts.PrivateIdentifier): string {
  return "__priv_" + name.text.slice(1);
}

export function memberBaseName(name: ts.PropertyName | undefined): string {
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))) return name.text;
  if (name && ts.isPrivateIdentifier(name)) return privateMemberMangledName(name);
  return "<computed>";
}

export function classMemberLegacyName(className: string, member: ts.ClassElement): string | null {
  if (ts.isConstructorDeclaration(member)) return `${className}_new`;
  if (!ts.isMethodDeclaration(member) && !ts.isGetAccessorDeclaration(member) && !ts.isSetAccessorDeclaration(member)) {
    return null;
  }
  const base = ts.isMethodDeclaration(member)
    ? (literalComputedInstanceMethodKey(member) ?? memberBaseName(member.name))
    : memberBaseName(member.name);
  if (ts.isGetAccessorDeclaration(member)) return `${className}_get_${base}`;
  if (ts.isSetAccessorDeclaration(member)) return `${className}_set_${base}`;
  return `${className}_${base}`;
}

export function functionDisplayName(node: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction): string {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) return node.name?.text ?? "<anonymous-function>";
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  if (ts.isPropertyAssignment(parent)) return memberBaseName(parent.name);
  return "<arrow>";
}

export function objectMemberDisplayName(
  node: ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,
): string {
  const base = memberBaseName(node.name);
  if (ts.isGetAccessorDeclaration(node)) return `get ${base}`;
  if (ts.isSetAccessorDeclaration(node)) return `set ${base}`;
  return base;
}
