// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { isAmbientDeclaration } from "../../shared/ambient-declarations.js";

const ASCII_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED_CLASS_METHOD_KEYS = new Set(["constructor", "new", "init"]);

function hasDecorators(node: ts.Node): boolean {
  return ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0;
}

function hasModifiers(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.length ?? 0) > 0;
}

function isPrimitiveTypeNode(type: ts.TypeNode | undefined, allowVoid: boolean): boolean {
  if (!type) return false;
  return (
    type.kind === ts.SyntaxKind.NumberKeyword ||
    type.kind === ts.SyntaxKind.StringKeyword ||
    type.kind === ts.SyntaxKind.BooleanKeyword ||
    (allowVoid && type.kind === ts.SyntaxKind.VoidKeyword)
  );
}

function isPlainMethod(method: ts.MethodDeclaration): boolean {
  return (
    method.body !== undefined &&
    method.typeParameters === undefined &&
    method.questionToken === undefined &&
    method.asteriskToken === undefined &&
    !hasModifiers(method) &&
    !hasDecorators(method) &&
    method.parameters.every(
      (parameter) =>
        ts.isIdentifier(parameter.name) &&
        parameter.type !== undefined &&
        isPrimitiveTypeNode(parameter.type, false) &&
        parameter.questionToken === undefined &&
        parameter.dotDotDotToken === undefined &&
        parameter.initializer === undefined,
    ) &&
    isPrimitiveTypeNode(method.type, true)
  );
}

function methodKey(method: ts.MethodDeclaration): string | undefined {
  if (ts.isIdentifier(method.name)) return method.name.text;
  if (!ts.isComputedPropertyName(method.name) || !ts.isStringLiteral(method.name.expression)) return undefined;
  const key = method.name.expression.text;
  if (!ASCII_IDENTIFIER.test(key) || RESERVED_CLASS_METHOD_KEYS.has(key)) return undefined;
  return key;
}

function isPlainZeroArgumentConstructor(member: ts.ClassElement): boolean {
  return (
    ts.isConstructorDeclaration(member) &&
    member.body !== undefined &&
    member.parameters.length === 0 &&
    member.typeParameters === undefined &&
    !hasModifiers(member) &&
    !hasDecorators(member)
  );
}

function isAdmissibleClass(member: ts.MethodDeclaration): ts.ClassDeclaration | undefined {
  const owner = member.parent;
  if (!ts.isClassDeclaration(owner) || owner.parent !== owner.getSourceFile() || !owner.name) return undefined;
  if (owner.heritageClauses !== undefined && owner.heritageClauses.length > 0) return undefined;
  if (isAmbientDeclaration(owner) || hasDecorators(owner)) return undefined;
  return owner;
}

/**
 * Resolve the exact key of a bounded computed instance method.
 *
 * `undefined` means that the declaration is outside this slice's proof. This
 * helper intentionally reads syntax only: it never evaluates a binding or a
 * computed expression and never infers a name from an unresolved sibling.
 */
export function literalComputedInstanceMethodKey(member: ts.MethodDeclaration): string | undefined {
  if (!ts.isComputedPropertyName(member.name) || !ts.isStringLiteral(member.name.expression)) return undefined;
  const owner = isAdmissibleClass(member);
  const candidateKey = methodKey(member);
  if (!owner || candidateKey === undefined || !isPlainMethod(member)) return undefined;

  const keys = new Set<string>();
  for (const sibling of owner.members) {
    if (ts.isSemicolonClassElement(sibling)) continue;
    if (ts.isConstructorDeclaration(sibling)) {
      if (!isPlainZeroArgumentConstructor(sibling)) return undefined;
      continue;
    }
    if (!ts.isMethodDeclaration(sibling) || !isPlainMethod(sibling)) return undefined;
    const siblingKey = methodKey(sibling);
    if (siblingKey === undefined || RESERVED_CLASS_METHOD_KEYS.has(siblingKey) || keys.has(siblingKey)) {
      return undefined;
    }
    keys.add(siblingKey);
  }
  return keys.has(candidateKey) ? candidateKey : undefined;
}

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
