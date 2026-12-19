// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 — the lib.dom facts the standalone DOM capability reads: which
// declarations the library owns, which lib interfaces are certified handle
// families, and which interfaces make a source touch the DOM surface. The
// certification (`dom-operation-census.ts`, `dom-slot-provenance.ts`) and the
// per-source authority detector (`dom-capability.ts`) share this one source.

import { ts } from "../ts-api.js";
import { DOM_CAPABILITY_OPS } from "../shared/contracts/dom-capability-ops.js";

/**
 * A certified handle's family, which is the `className` of its
 * `capability-extern` value kind. `HTMLElement` is the one element handle:
 * `Node`, `Element` and every lib `HTML*Element` share it, so
 * `el.innerHTML` on an `HTMLDivElement` certifies the `Element_set_innerHTML`
 * import.
 */
export type IrStandaloneDomFamily = "Document" | "HTMLElement" | "CSSStyleDeclaration";

/** The lib interfaces whose values are handles, by family; the table's `className`s are among them. */
const LIB_HANDLE_INTERFACE_FAMILIES: ReadonlyMap<string, IrStandaloneDomFamily> = new Map([
  ["Document", "Document"],
  ["Node", "HTMLElement"],
  ["Element", "HTMLElement"],
  ["HTMLElement", "HTMLElement"],
  ["CSSStyleDeclaration", "CSSStyleDeclaration"],
]);

/**
 * The lib interfaces whose members or values demand DOM authority: the handle
 * interfaces, every interface the table's members are declared by, and the
 * window surfaces through which a source reaches `document` and its events.
 */
export const LIB_DOM_SURFACE_INTERFACES: ReadonlySet<string> = new Set([
  ...LIB_HANDLE_INTERFACE_FAMILIES.keys(),
  ...DOM_CAPABILITY_OPS.flatMap((op) => op.declaredBy),
  "Window",
  "WindowEventHandlers",
  "GlobalEventHandlers",
]);

/** The family of a lib interface named by the table (`Element`, `Node`, …). */
export function libInterfaceFamily(name: string): IrStandaloneDomFamily | undefined {
  return LIB_HANDLE_INTERFACE_FAMILIES.get(name);
}

/**
 * The library file a declaration lives in. The in-memory checker concatenates
 * the web libraries into `lib.d.ts`; ordinary TypeScript Programs retain
 * `lib.dom.d.ts`. A user ambient declaration with a DOM-shaped name is neither.
 */
function libraryFile(node: ts.Node): "lib" | "lib.dom" | undefined {
  const source = node.getSourceFile();
  if (!source.isDeclarationFile) return undefined;
  const normalized = source.fileName.replace(/\\/g, "/");
  if (normalized.endsWith("/lib.dom.d.ts")) return "lib.dom";
  return normalized === "lib.d.ts" || normalized.endsWith("/lib.d.ts") ? "lib" : undefined;
}

export function isLibraryDeclaration(node: ts.Node): boolean {
  return libraryFile(node) !== undefined;
}

export function declarationsAreLibraryOwned(symbol: ts.Symbol | undefined): boolean {
  const declarations = symbol?.declarations;
  return declarations !== undefined && declarations.length > 0 && declarations.every(isLibraryDeclaration);
}

/** The interface (or class) that declares a member directly. */
export function declaringInterfaceName(declaration: ts.Node): string | undefined {
  const parent = declaration.parent;
  return (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name !== undefined
    ? parent.name.text
    : undefined;
}

/** A lib declaration on the DOM surface: anything in `lib.dom.d.ts`, or a surface interface's member. */
export function isLibDomSurfaceDeclaration(declaration: ts.Node): boolean {
  const file = libraryFile(declaration);
  const owner = declaringInterfaceName(declaration);
  return file === "lib.dom" || (file === "lib" && owner !== undefined && LIB_DOM_SURFACE_INTERFACES.has(owner));
}

/** `HTMLDivElement` and its siblings: a lib interface whose base chain reaches lib `HTMLElement`. */
function extendsLibHtmlElement(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (!type.isClassOrInterface()) return false;
  return checker.getBaseTypes(type).some((base) => {
    const symbol = base.getSymbol();
    return (
      (symbol?.name === "HTMLElement" && declarationsAreLibraryOwned(symbol)) || extendsLibHtmlElement(base, checker)
    );
  });
}

/** The family of one lib-declared object type; a union, a user alias or a user class has none. */
export function domHandleFamily(type: ts.Type, checker: ts.TypeChecker): IrStandaloneDomFamily | undefined {
  if ((type.flags & ts.TypeFlags.Object) === 0 || type.isUnion() || type.isIntersection()) return undefined;
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (!declarationsAreLibraryOwned(symbol)) return undefined;
  return libInterfaceFamily(symbol!.name) ?? (extendsLibHtmlElement(type, checker) ? "HTMLElement" : undefined);
}

export function exactDomFamily(expr: ts.Expression, checker: ts.TypeChecker): IrStandaloneDomFamily | undefined {
  return domHandleFamily(checker.getTypeAtLocation(expr), checker);
}

/** The lib `declare var document: Document`, never a local or user binding of that name. */
export function ambientDocumentSymbol(node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (node.text !== "document") return undefined;
  const symbol = checker.getSymbolAtLocation(node);
  if (!declarationsAreLibraryOwned(symbol)) return undefined;
  const declarations = symbol!.declarations!;
  if (!declarations.every(ts.isVariableDeclaration)) return undefined;
  return exactDomFamily(node, checker) === "Document" ? symbol : undefined;
}
