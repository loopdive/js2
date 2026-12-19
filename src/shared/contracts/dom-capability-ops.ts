// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8053 — the one table of the closed standalone DOM embedder ABI. The
// contract's import lists and descriptor checks, the capability registry, the
// runtime adapter's import and string-site types and the IR certification all
// derive from these rows, so a new DOM operation is one row here instead of an
// edit in each consumer.

/** Frozen capability headers. The registry spells the namespace from the id. */
export const DOM_CAPABILITY_HEADERS = Object.freeze({
  dom: Object.freeze({
    version: 1,
    permissions: Object.freeze(["dom:subtree-read", "dom:subtree-write", "dom:create-element"] as const),
  }),
  "dom-interaction": Object.freeze({
    version: 1,
    permissions: Object.freeze(["dom:event-listen", "dom:style-write"] as const),
  }),
} as const);

export type DomCapabilityId = keyof typeof DOM_CAPABILITY_HEADERS;

interface DomCapabilityOpRow {
  readonly capability: DomCapabilityId;
  readonly importName: string;
  /**
   * The extern class the import descriptor carries (the ABI receiver family),
   * or null for a declared global. The descriptor arity is `params.length`.
   */
  readonly className: string | null;
  readonly action: "global" | "get" | "set" | "method";
  readonly member: string;
  readonly params: readonly "externref"[];
  readonly results: readonly "externref"[];
  /** The argument that carries a compiler-owned native string; a setter's is its `value`. */
  readonly stringArg: string | null;
}

const X = "externref";

// Row order is the published import order of each capability.
// prettier-ignore
const ROWS = [
  { capability: "dom", importName: "global_document", className: null, action: "global", member: "document", params: [], results: [X], stringArg: null },
  { capability: "dom", importName: "Document_createElement", className: "Document", action: "method", member: "createElement", params: [X, X, X], results: [X], stringArg: "tagName" },
  { capability: "dom", importName: "Document_get_body", className: "Document", action: "get", member: "body", params: [X], results: [X], stringArg: null },
  { capability: "dom", importName: "Element_set_innerHTML", className: "Element", action: "set", member: "innerHTML", params: [X, X], results: [], stringArg: "value" },
  { capability: "dom", importName: "Element_set_textContent", className: "Element", action: "set", member: "textContent", params: [X, X], results: [], stringArg: "value" },
  { capability: "dom", importName: "CSSStyleDeclaration_set_cssText", className: "CSSStyleDeclaration", action: "set", member: "cssText", params: [X, X], results: [], stringArg: "value" },
  { capability: "dom", importName: "HTMLElement_get_style", className: "HTMLElement", action: "get", member: "style", params: [X], results: [X], stringArg: null },
  { capability: "dom", importName: "Node_appendChild", className: "Node", action: "method", member: "appendChild", params: [X, X], results: [X], stringArg: null },
  { capability: "dom-interaction", importName: "HTMLElement_addEventListener", className: "HTMLElement", action: "method", member: "addEventListener", params: [X, X, X, X], results: [], stringArg: "type" },
  { capability: "dom-interaction", importName: "CSSStyleDeclaration_set_background", className: "CSSStyleDeclaration", action: "set", member: "background", params: [X, X], results: [], stringArg: "value" },
] as const satisfies readonly DomCapabilityOpRow[];

type DomCapabilityOpLiteral = (typeof ROWS)[number];

export type DomCapabilityOp<C extends DomCapabilityId = DomCapabilityId> = Extract<
  DomCapabilityOpLiteral,
  { readonly capability: C }
>;

export type DomCapabilityImportName<C extends DomCapabilityId = DomCapabilityId> = DomCapabilityOp<C>["importName"];

/** Import names of one action (`"set"`: the four string setters). */
export type DomCapabilityActionImportName<A extends DomCapabilityOpRow["action"]> = Extract<
  DomCapabilityOpLiteral,
  { readonly action: A }
>["importName"];

type StringSiteOf<R> = R extends {
  readonly className: infer C extends string;
  readonly member: infer M extends string;
  readonly stringArg: infer A extends string;
  readonly action: infer Action;
}
  ? Action extends "set"
    ? `${C}.${M}`
    : `${C}.${M} ${A}`
  : never;

/** The label a native-string projection reports: `Element.innerHTML`, `Document.createElement tagName`. */
export type DomCapabilityStringSite = StringSiteOf<DomCapabilityOpLiteral>;

// Authority checks read these rows, so every row and list is frozen.
const freezeRow = <R extends DomCapabilityOpRow>(row: R): R =>
  Object.freeze({ ...row, params: Object.freeze(row.params), results: Object.freeze(row.results) });

const DOM_CAPABILITY_OPS: readonly DomCapabilityOp[] = Object.freeze(ROWS.map(freezeRow));

export function domCapabilityOps<C extends DomCapabilityId>(capability: C): readonly DomCapabilityOp<C>[] {
  return Object.freeze(DOM_CAPABILITY_OPS.filter((op): op is DomCapabilityOp<C> => op.capability === capability));
}

function importNames<R extends DomCapabilityOp>(ops: readonly R[]): readonly R["importName"][] {
  return Object.freeze(ops.map((op) => op.importName));
}

export const DOM_CAPABILITY_IMPORT_NAMES = importNames(domCapabilityOps("dom"));
export const DOM_INTERACTION_IMPORT_NAMES = importNames(domCapabilityOps("dom-interaction"));
