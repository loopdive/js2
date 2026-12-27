// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6790: which module reads a struct is decided per linked project, so a second project is never answered by the
// first one's exports.

import { describe, expect, it } from "vitest";
import { createCrossModuleStructOwners } from "../src/runtime/cross-module-struct-owners.js";

describe("#6790 each linked instantiation is its own decoder project", () => {
  // Two instances of ONE provider binary share canonical WasmGC types, so each
  // names the other's structs (the #5364 model). Consumers name nothing.
  const fakeModule = (names: Set<object>): Record<string, Function> => ({
    __struct_field_names: (obj: object) => (names.has(obj) ? "year,month,day" : ""),
  });

  /** Replays `instantiateLinkedProviders` + `wireCompiledInstance` for two projects, no reset. */
  function twoProjects() {
    const registry = createCrossModuleStructOwners(() => true);
    const struct1 = {};
    const struct2 = {};
    const shared = new Set([struct1, struct2]);
    const [provider1, consumer1, provider2, consumer2] = [
      fakeModule(shared),
      fakeModule(new Set()),
      fakeModule(shared),
      fakeModule(new Set()),
    ];
    const [root1, root2] = [{}, {}];
    registry.beginProject(root1);
    registry.registerModule(provider1, root1);
    registry.registerModule(consumer1, root1);
    registry.beginProject(root2);
    registry.registerModule(provider2, root2);
    registry.registerModule(consumer2, root2);
    return { registry, struct1, struct2, provider1, consumer1, provider2, consumer2, root1 };
  }

  it("the second project decodes through its own provider with no reset call", () => {
    const { registry, struct2, provider2, consumer2 } = twoProjects();
    // Before #6790: provider1 — the first module in the process-wide Set that
    // could name the struct.
    expect(registry.decoderFor(struct2, consumer2)).toBe(provider2);
    expect(registry.peersOf(consumer2)).toEqual([provider2]);
  });

  it("the first project keeps working while the second is live (a reset could not)", () => {
    const { registry, struct1, provider1, consumer1, provider2 } = twoProjects();
    expect(registry.decoderFor(struct1, consumer1)).toBe(provider1);
    expect(registry.peersOf(consumer1)).not.toContain(provider2);
  });

  it("resolves a host-bridge export view through its raw module's project", () => {
    const { registry, struct1, provider1, consumer1 } = twoProjects();
    // `_hostBridgeExportView` hands readers `Object.create(rawExports)`.
    expect(registry.decoderFor(struct1, Object.create(consumer1))).toBe(provider1);
  });

  it("keeps a re-registered module in its own project after a newer one opened", () => {
    const { registry, struct1, provider1, consumer1, provider2 } = twoProjects();
    // `wrapLinkedProviderValue` re-registers its provider, without a root, on
    // every crossing — possibly long after the next project opened.
    registry.registerModule(provider1);
    expect(registry.decoderFor(struct1, consumer1)).toBe(provider1);
    expect(registry.peersOf(provider2)).not.toContain(provider1);
  });

  it("answers a reader outside every project from the newest project", () => {
    const { registry, struct2, provider2 } = twoProjects();
    expect(registry.decoderFor(struct2, undefined)).toBe(provider2);
    expect(registry.decoderFor(struct2, fakeModule(new Set()))).toBe(provider2);
  });
});
