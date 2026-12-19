// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8156 — every DOM import list is derived from the one operation table.

import { describe, expect, it } from "vitest";

import { PLATFORM_CAPABILITY_REGISTRY } from "../src/capability-registry.js";
import {
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_CAPABILITY_PERMISSIONS,
  DOM_INTERACTION_CAPABILITY_PERMISSIONS,
  DOM_INTERACTION_IMPORT_NAMES,
  isDomCapabilityImportDescriptor,
  isDomInteractionImportDescriptor,
} from "../src/dom-capability-contract.js";
import type { ImportDescriptor } from "../src/index.js";
import {
  DOM_CAPABILITY_HEADERS,
  DOM_CAPABILITY_OPS,
  type DomCapabilityId,
} from "../src/shared/contracts/dom-capability-ops.js";

const namesOf = (id: DomCapabilityId) =>
  DOM_CAPABILITY_OPS.filter((op) => op.capability === id).map((op) => op.importName);

function descriptorOf(op: (typeof DOM_CAPABILITY_OPS)[number]): ImportDescriptor {
  return {
    module: "env",
    name: op.importName,
    kind: "func",
    paramCount: op.params.length,
    intent:
      op.action === "global"
        ? { type: "declared_global", name: op.member }
        : { type: "extern_class", className: op.className!, action: op.action, member: op.member },
  } as ImportDescriptor;
}

describe("#8156 DOM capability operation table", () => {
  it("is the source of the contract and IR import-name lists", () => {
    expect(DOM_CAPABILITY_IMPORT_NAMES).toEqual(namesOf("dom"));
    expect(DOM_INTERACTION_IMPORT_NAMES).toEqual(namesOf("dom-interaction"));
    expect(Object.isFrozen(DOM_CAPABILITY_OPS)).toBe(true);
    expect(DOM_CAPABILITY_OPS.every((op) => Object.isFrozen(op) && Object.isFrozen(op.params))).toBe(true);
  });

  it("is the source of the registry's embedder providers and permissions", () => {
    for (const id of ["dom", "dom-interaction"] as const) {
      const definition = PLATFORM_CAPABILITY_REGISTRY[id]!;
      expect(definition.permissions).toEqual(DOM_CAPABILITY_HEADERS[id].permissions);
      expect(definition.abiVersion).toBe(DOM_CAPABILITY_HEADERS[id].version);
      expect(definition.providers.map((provider) => provider.id)).toEqual(["embedder"]);
      expect(definition.providers[0]!.imports).toEqual(
        DOM_CAPABILITY_OPS.filter((op) => op.capability === id).map(({ importName, params, results }) => ({
          name: importName,
          kind: "func",
          params,
          results,
        })),
      );
    }
    expect(DOM_CAPABILITY_PERMISSIONS).toBe(DOM_CAPABILITY_HEADERS.dom.permissions);
    expect(DOM_INTERACTION_CAPABILITY_PERMISSIONS).toBe(DOM_CAPABILITY_HEADERS["dom-interaction"].permissions);
  });

  it("accepts each row's descriptor in exactly its own capability", () => {
    for (const op of DOM_CAPABILITY_OPS) {
      const descriptor = descriptorOf(op);
      expect(isDomCapabilityImportDescriptor(descriptor), op.importName).toBe(op.capability === "dom");
      expect(isDomInteractionImportDescriptor(descriptor), op.importName).toBe(op.capability === "dom-interaction");
      const wrongArity = { ...descriptor, paramCount: op.params.length + 1 } as ImportDescriptor;
      expect(isDomCapabilityImportDescriptor(wrongArity) || isDomInteractionImportDescriptor(wrongArity)).toBe(false);
    }
  });

  it("keeps each row's permission and string sites inside its header and signature", () => {
    for (const op of DOM_CAPABILITY_OPS) {
      expect(DOM_CAPABILITY_HEADERS[op.capability].permissions as readonly string[]).toContain(op.permission);
      expect(
        op.stringSites.every((site) => site > 0 && site < op.params.length),
        op.importName,
      ).toBe(true);
    }
  });
});
