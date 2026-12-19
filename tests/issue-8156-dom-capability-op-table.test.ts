// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8156 — the DOM ABI derived from the one operation table, pinned against a
// literal snapshot of the published dom@1 and dom-interaction@1 surface.

import { describe, expect, it } from "vitest";

import { PLATFORM_CAPABILITY_REGISTRY } from "../src/capability-registry.js";
import {
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_INTERACTION_IMPORT_NAMES,
  isDomCapabilityImportDescriptor,
  isDomInteractionImportDescriptor,
} from "../src/dom-capability-contract.js";
import type { ImportDescriptor, ImportIntent } from "../src/index.js";
import { domCapabilityOps } from "../src/shared/contracts/dom-capability-ops.js";

const X = "externref";

interface PublishedImport {
  readonly capability: "dom" | "dom-interaction";
  readonly name: string;
  readonly params: readonly string[];
  readonly results: readonly string[];
  /** The descriptor intent the adapter authenticates; its arity is `params.length`. */
  readonly intent: ImportIntent;
}

// prettier-ignore
const PUBLISHED: readonly PublishedImport[] = [
  { capability: "dom", name: "global_document", params: [], results: [X], intent: { type: "declared_global", name: "document" } },
  { capability: "dom", name: "Document_createElement", params: [X, X, X], results: [X], intent: { type: "extern_class", className: "Document", action: "method", member: "createElement" } },
  { capability: "dom", name: "Document_get_body", params: [X], results: [X], intent: { type: "extern_class", className: "Document", action: "get", member: "body" } },
  { capability: "dom", name: "Element_set_innerHTML", params: [X, X], results: [], intent: { type: "extern_class", className: "Element", action: "set", member: "innerHTML" } },
  { capability: "dom", name: "Element_set_textContent", params: [X, X], results: [], intent: { type: "extern_class", className: "Element", action: "set", member: "textContent" } },
  { capability: "dom", name: "CSSStyleDeclaration_set_cssText", params: [X, X], results: [], intent: { type: "extern_class", className: "CSSStyleDeclaration", action: "set", member: "cssText" } },
  { capability: "dom", name: "HTMLElement_get_style", params: [X], results: [X], intent: { type: "extern_class", className: "HTMLElement", action: "get", member: "style" } },
  { capability: "dom", name: "Node_appendChild", params: [X, X], results: [X], intent: { type: "extern_class", className: "Node", action: "method", member: "appendChild" } },
  { capability: "dom-interaction", name: "HTMLElement_addEventListener", params: [X, X, X, X], results: [], intent: { type: "extern_class", className: "HTMLElement", action: "method", member: "addEventListener" } },
  { capability: "dom-interaction", name: "CSSStyleDeclaration_set_background", params: [X, X], results: [], intent: { type: "extern_class", className: "CSSStyleDeclaration", action: "set", member: "background" } },
];

const PUBLISHED_PERMISSIONS = {
  dom: ["dom:subtree-read", "dom:subtree-write", "dom:create-element"],
  "dom-interaction": ["dom:event-listen", "dom:style-write"],
} as const;

const publishedOf = (capability: PublishedImport["capability"]) =>
  PUBLISHED.filter((entry) => entry.capability === capability);

const descriptorOf = (entry: PublishedImport, paramCount = entry.params.length): ImportDescriptor => ({
  module: "env",
  name: entry.name,
  kind: "func",
  paramCount,
  intent: entry.intent,
});

describe("#8156 DOM capability operation table", () => {
  it("publishes the exact import lists, registry headers and providers", () => {
    expect(DOM_CAPABILITY_IMPORT_NAMES).toEqual(publishedOf("dom").map(({ name }) => name));
    expect(DOM_INTERACTION_IMPORT_NAMES).toEqual(publishedOf("dom-interaction").map(({ name }) => name));
    for (const capability of ["dom", "dom-interaction"] as const) {
      const definition = PLATFORM_CAPABILITY_REGISTRY[capability]!;
      expect(definition).toMatchObject({
        id: capability,
        abiNamespace: `js2wasm:capability/${capability}`,
        abiVersion: 1,
        permissions: PUBLISHED_PERMISSIONS[capability],
      });
      expect(definition.providers).toEqual([
        {
          id: "embedder",
          environments: ["none"],
          importNamespace: "env",
          completeImportContract: true,
          imports: publishedOf(capability).map(({ name, params, results }) => ({
            name,
            kind: "func",
            params,
            results,
          })),
        },
      ]);
    }
  });

  it("accepts each published descriptor in exactly its own capability", () => {
    for (const entry of PUBLISHED) {
      const descriptor = descriptorOf(entry);
      expect(isDomCapabilityImportDescriptor(descriptor), entry.name).toBe(entry.capability === "dom");
      expect(isDomInteractionImportDescriptor(descriptor), entry.name).toBe(entry.capability === "dom-interaction");
      const wrongArity = descriptorOf(entry, entry.params.length + 1);
      expect(isDomCapabilityImportDescriptor(wrongArity) || isDomInteractionImportDescriptor(wrongArity)).toBe(false);
    }
  });

  it("freezes every row the authority checks read", () => {
    for (const capability of ["dom", "dom-interaction"] as const) {
      const ops = domCapabilityOps(capability);
      expect(Object.isFrozen(ops)).toBe(true);
      expect(ops.every((op) => Object.isFrozen(op) && Object.isFrozen(op.params) && Object.isFrozen(op.results))).toBe(
        true,
      );
    }
  });
});
