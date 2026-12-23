// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4576 — the per-source DOM authority detector. The certification itself is
// `dom-certification.ts` (#8169).

import { isBindingSiteName, isNonReferenceName, isTypePosition } from "../../shared/binding-writes.js";
import { ts, forEachChild } from "../../ts-api.js";
import {
  ambientDocumentSymbol,
  declarationsAreLibraryOwned,
  exactDomFamily,
  isLibDomSurfaceDeclaration,
  LIB_DOM_SURFACE_INTERFACES,
} from "./dom-handle-family.js";
import {
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_INTERACTION_IMPORT_NAMES,
} from "../../shared/contracts/dom-capability-ops.js";

function typeContainsLibraryDomSurface(type: ts.Type, seen: Set<ts.Type> = new Set()): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.isUnionOrIntersection()) {
    return type.types.some((member) => typeContainsLibraryDomSurface(member, seen));
  }
  const symbol = type.aliasSymbol ?? type.getSymbol();
  return symbol !== undefined && LIB_DOM_SURFACE_INTERFACES.has(symbol.name) && declarationsAreLibraryOwned(symbol);
}

/** A member name or label, never a binding: `isNonReferenceName` without the declared names, plus a binding element's key. */
function isNonBindingPropertyName(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isBindingElement(parent) && parent.propertyName === identifier) return true;
  return isNonReferenceName(identifier) && !isBindingSiteName(identifier);
}

/**
 * Recognize the global spelling even when the checker cannot prove lib.dom
 * ownership. In particular, `declare const document: any` must not erase the
 * authority demand. Ordinary object members named `document` are not binding
 * declarations or value references, so they remain a negative control.
 */
function isPossiblyDocumentValueBindingOrReference(identifier: ts.Identifier): boolean {
  if (identifier.text !== "document" || isNonBindingPropertyName(identifier) || isTypePosition(identifier)) {
    return false;
  }
  // After excluding type-only and non-binding names, any remaining spelling is
  // either a runtime binding or a value reference. Fail closed when the
  // checker has erased it to `any` rather than attempting to enumerate every
  // expression-parent kind.
  return true;
}

function moduleExportsLibraryDomSurface(
  moduleSymbol: ts.Symbol,
  checker: ts.TypeChecker,
  location: ts.Node,
  seen: Set<ts.Symbol>,
): boolean {
  if (seen.has(moduleSymbol)) return false;
  seen.add(moduleSymbol);
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const type = checker.getTypeOfSymbolAtLocation(exported, location);
    if (typeContainsLibraryDomSurface(type)) return true;

    const aliased = (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : undefined;
    if (aliased && (aliased.flags & ts.SymbolFlags.Transient) !== 0 && (type.flags & ts.TypeFlags.Any) !== 0) {
      return true;
    }
    const typeSymbol = type.aliasSymbol ?? type.getSymbol();
    const nestedModule =
      aliased && (aliased.flags & ts.SymbolFlags.Module) !== 0
        ? aliased
        : typeSymbol && (typeSymbol.flags & ts.SymbolFlags.Module) !== 0
          ? typeSymbol
          : undefined;
    if (nestedModule && moduleExportsLibraryDomSurface(nestedModule, checker, location, seen)) return true;
  }
  return false;
}

function namespaceImportExportsLibraryDomSurface(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
  if (!ts.isNamespaceImport(identifier.parent) || identifier.parent.name !== identifier) return false;
  const alias = checker.getSymbolAtLocation(identifier);
  if (!alias || (alias.flags & ts.SymbolFlags.Alias) === 0) return true;
  return moduleExportsLibraryDomSurface(checker.getAliasedSymbol(alias), checker, identifier, new Set());
}

/**
 * Conservative per-source authority detector for multi-module planning.
 *
 * A source that mentions a `document` binding/reference, a lib.dom-owned
 * member or namespace export, or one of the explicit provider descriptor
 * spellings must possess its own exact capability plan. Returning true on
 * checker uncertainty is deliberate: a second source may not borrow the entry
 * source's ctx-global DOM imports.
 */
export function sourceTouchesIrStandaloneDomSurface(checker: ts.TypeChecker, sourceFile: ts.SourceFile): boolean {
  const reservedImportNames = new Set<string>([...DOM_CAPABILITY_IMPORT_NAMES, ...DOM_INTERACTION_IMPORT_NAMES]);
  let touches = false;
  const visit = (node: ts.Node): void => {
    if (touches) return;
    try {
      if (
        ts.isIdentifier(node) &&
        (reservedImportNames.has(node.text) ||
          isPossiblyDocumentValueBindingOrReference(node) ||
          (!isTypePosition(node) && ambientDocumentSymbol(node, checker) !== undefined) ||
          namespaceImportExportsLibraryDomSurface(node, checker))
      ) {
        touches = true;
        return;
      }
      if (
        (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        !isTypePosition(node) &&
        typeContainsLibraryDomSurface(checker.getTypeAtLocation(node))
      ) {
        touches = true;
        return;
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        if (exactDomFamily(node.expression, checker) !== undefined || exactDomFamily(node, checker) !== undefined) {
          touches = true;
          return;
        }
      }
      if (ts.isPropertyAccessExpression(node)) {
        if (checker.getSymbolAtLocation(node.name)?.declarations?.some(isLibDomSurfaceDeclaration)) {
          touches = true;
          return;
        }
      }
    } catch {
      touches = true;
      return;
    }
    forEachChild(node, visit);
  };
  visit(sourceFile);
  return touches;
}
