// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 — module storage of DOM handles, certified by provenance. A slot is
// any top-level binding whose checker type holds a handle; it gets the IR's
// typed `capability-extern` storage only when every write is `null` or a
// certified producer result and every read is handed to a certified
// operation. Names never matter.

import { ts, forEachChild } from "../../ts-api.js";
import type { IrModuleCapabilityExternValueKind } from "../modules/module-binding-value-kinds.js";
import type { DomModuleBindingCertifier, IrStandaloneDomFamily } from "./dom-capability-plan.js";
import { domHandleFamily } from "./dom-handle-family.js";
import {
  consumesDomHandle,
  isPlainCall,
  operationResultFamily,
  type DomOperationCensus,
} from "./dom-operation-census.js";

const handleKind = (className: IrStandaloneDomFamily): IrModuleCapabilityExternValueKind =>
  Object.freeze({ kind: "capability-extern", capability: "dom", className });

const DOM_HANDLE_KINDS: Readonly<Record<IrStandaloneDomFamily, IrModuleCapabilityExternValueKind>> = Object.freeze({
  Document: handleKind("Document"),
  HTMLElement: handleKind("HTMLElement"),
  CSSStyleDeclaration: handleKind("CSSStyleDeclaration"),
});

function targetSymbol(identifier: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(identifier);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The only declaration of an identifier's (alias-resolved) symbol. */
function soleDeclaration(identifier: ts.Identifier, checker: ts.TypeChecker): ts.Declaration | undefined {
  const symbol = targetSymbol(identifier, checker);
  return symbol?.declarations?.length === 1 && symbol.valueDeclaration === symbol.declarations[0]
    ? symbol.valueDeclaration
    : undefined;
}

function isNullLiteral(node: ts.Node): boolean {
  return node.kind === ts.SyntaxKind.NullKeyword;
}

/**
 * A factory returns one fresh handle: its body has no nested function, one
 * `const` local initialized by a certified operation, and one `return` of that
 * local as its last statement, which is otherwise only handed to certified operations.
 */
function factoryResultFamily(
  owner: ts.FunctionDeclaration,
  census: DomOperationCensus,
  checker: ts.TypeChecker,
): IrStandaloneDomFamily | undefined {
  const declared = owner.type && domHandleFamily(checker.getTypeFromTypeNode(owner.type), checker);
  if (!owner.body || declared === undefined) return undefined;
  const produced: ts.VariableDeclaration[] = [];
  const returns: ts.ReturnStatement[] = [];
  let closed = true;
  const inspect = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) closed = false;
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      operationResultFamily(node.initializer, census.operations) === declared
    ) {
      produced.push(node);
    }
    if (ts.isReturnStatement(node)) returns.push(node);
    if (closed) forEachChild(node, inspect);
  };
  forEachChild(owner.body, inspect);
  const local = produced.length === 1 ? produced[0]! : undefined;
  // The one `return` ends the body, so no path falls off the end with `undefined`.
  const returned =
    returns.length === 1 && owner.body.statements.at(-1) === returns[0] ? returns[0]!.expression : undefined;
  if (
    !closed ||
    !local ||
    !ts.isIdentifier(local.name) ||
    !ts.isVariableDeclarationList(local.parent) ||
    (local.parent.flags & ts.NodeFlags.Const) === 0 ||
    !returned ||
    !ts.isIdentifier(returned) ||
    soleDeclaration(returned, checker) !== local
  ) {
    return undefined;
  }
  const inspectUses = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node !== local.name &&
      node !== returned &&
      checker.getSymbolAtLocation(node)?.valueDeclaration === local &&
      !consumesDomHandle(node, declared, census.operations)
    ) {
      closed = false;
    }
    if (closed) forEachChild(node, inspectUses);
  };
  inspectUses(owner.body);
  return closed ? declared : undefined;
}

/** A type that can hold a handle: a handle family itself, or a union with one among its members. */
function holdsDomHandle(type: ts.Type, checker: ts.TypeChecker): boolean {
  return (type.isUnion() ? type.types : [type]).some((member) => domHandleFamily(member, checker) !== undefined);
}

/** Every identifier a top-level declaration binds, through destructuring patterns. */
export function boundIdentifiers(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundIdentifiers(element.name)));
}

/**
 * The one slot shape the IR stores typed: `let x: <family> | null = null`, the
 * sole declaration of a plain identifier. `undefined` is not a member: the
 * typed storage has one empty value, `null`.
 */
function storableSlotFamily(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker,
): IrStandaloneDomFamily | undefined {
  if (
    !ts.isIdentifier(declaration.name) ||
    !declaration.initializer ||
    !isNullLiteral(declaration.initializer) ||
    (declaration.parent.flags & ts.NodeFlags.Let) === 0 ||
    soleDeclaration(declaration.name, checker) !== declaration
  ) {
    return undefined;
  }
  const type = checker.getTypeAtLocation(declaration.name);
  if (!type.isUnion() || type.types.length !== 2) return undefined;
  const handle = type.types.find((member) => (member.flags & ts.TypeFlags.Null) === 0);
  return type.types.some((member) => (member.flags & ts.TypeFlags.Null) !== 0) && handle
    ? domHandleFamily(handle, checker)
    : undefined;
}

function isStrictNullComparison(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    ((parent.left === identifier && isNullLiteral(parent.right)) ||
      (parent.right === identifier && isNullLiteral(parent.left)))
  );
}

/**
 * Certify the program's DOM module slots by provenance. With `closedStorage`
 * (the interaction component publishes one closed authority) a slot the census
 * cannot prove makes the plan unavailable; otherwise that slot keeps its
 * ordinary storage, and the dom@1 provider's run-time subtree check guards the
 * handles read from it.
 */
export function certifyDomModuleSlots(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  census: DomOperationCensus,
  closedStorage: boolean,
): DomModuleBindingCertifier | undefined {
  const factories = new Map<ts.Declaration, IrStandaloneDomFamily>();
  for (const owner of census.owners) {
    const family = factoryResultFamily(owner, census, checker);
    if (family !== undefined) factories.set(owner, family);
  }
  const producerResultFamily = (value: ts.Expression): IrStandaloneDomFamily | undefined => {
    const direct = operationResultFamily(value, census.operations);
    if (direct !== undefined || !ts.isCallExpression(value) || !isPlainCall(value)) return direct;
    const factory = ts.isIdentifier(value.expression) ? soleDeclaration(value.expression, checker) : undefined;
    return factory && checker.getResolvedSignature(value)?.getDeclaration() === factory
      ? factories.get(factory)
      : undefined;
  };

  let unprovable = false;
  const slots = new Map<ts.VariableDeclaration, IrStandaloneDomFamily>();
  for (const sourceFile of sourceFiles) {
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const holds = boundIdentifiers(declaration.name).some((name) =>
          holdsDomHandle(checker.getTypeAtLocation(name), checker),
        );
        if (!holds) continue;
        const family = storableSlotFamily(declaration, checker);
        if (family === undefined) unprovable = true;
        else slots.set(declaration, family);
      }
    }
  }

  const useIsCertified = (identifier: ts.Identifier, family: IrStandaloneDomFamily): boolean => {
    const parent = identifier.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === identifier &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      return isNullLiteral(parent.right) || producerResultFamily(parent.right) === family;
    }
    return isStrictNullComparison(identifier) || consumesDomHandle(identifier, family, census.operations);
  };
  const inspect = (node: ts.Node): void => {
    const declaration = ts.isIdentifier(node) ? soleDeclaration(node, checker) : undefined;
    const slot = declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
    const family = slot && slots.get(slot);
    if (family !== undefined && node !== slot!.name && !useIsCertified(node as ts.Identifier, family)) {
      slots.delete(slot!);
      unprovable = true;
    }
    forEachChild(node, inspect);
  };
  for (const sourceFile of sourceFiles) inspect(sourceFile);
  if (closedStorage && unprovable) return undefined;

  return (declaration, writeValue) => {
    const family = slots.get(declaration);
    if (family === undefined) return undefined;
    const certified =
      writeValue === undefined || isNullLiteral(writeValue) || producerResultFamily(writeValue) === family;
    return certified ? DOM_HANDLE_KINDS[family] : undefined;
  };
}
