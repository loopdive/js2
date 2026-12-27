// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5379: the registry of modules asks a module that is still in use before one that is not.
import { describe, expect, it } from "vitest";
import { createCrossModuleStructOwners } from "../src/runtime/cross-module-struct-owners.js";

/**
 * One module's export surface. `owns` is what it minted; `aliases` is what it
 * can merely NAME. Two instances of one binary share canonical WasmGC types, so
 * each names the other's structs — that is what `aliases` models.
 */
function fakeModule(owns: Set<object>, aliases: Set<object>): Record<string, Function> {
  return {
    __struct_field_names: (obj: object) => (owns.has(obj) || aliases.has(obj) ? "year,month,day" : ""),
  };
}

describe("#5379 — a retired module never answers ahead of a live one", () => {
  it("a cache entry from the previous project loses to the live project", () => {
    const registry = createCrossModuleStructOwners(() => true);
    const struct = {};
    const provider1 = fakeModule(new Set([struct]), new Set());
    const consumer1 = fakeModule(new Set(), new Set());
    // Project 2 is a second instance of the SAME binary, so it can name the
    // struct type — which is exactly why the stale entry is dangerous.
    const provider2 = fakeModule(new Set(), new Set([struct]));
    const consumer2 = fakeModule(new Set(), new Set());

    registry.registerModule(provider1);
    registry.registerModule(consumer1);
    // Project 1 reads it once, so the cache learns struct -> provider1.
    expect(registry.decoderFor(struct, consumer1)).toBe(provider1);

    registry.reset();
    registry.registerModule(provider2);
    registry.registerModule(consumer2);

    // Base answers `provider1` straight out of the cache — a module the
    // registry has already retired, chosen over the live project without ever
    // probing it.
    expect(registry.decoderFor(struct, consumer2)).toBe(provider2);
  });

  it("the retired entry is KEPT as the fallback when no live module can decode", () => {
    // Dropping the entry instead of demoting it would turn a working read of a
    // surviving cross-project value into the `ref.test`-miss default (0). The
    // retired module's Wasm instance is alive for as long as the struct is.
    const registry = createCrossModuleStructOwners(() => true);
    const struct = {};
    const provider1 = fakeModule(new Set([struct]), new Set());
    const consumer1 = fakeModule(new Set(), new Set());
    const provider2 = fakeModule(new Set(), new Set());
    const consumer2 = fakeModule(new Set(), new Set());

    registry.registerModule(provider1);
    registry.registerModule(consumer1);
    expect(registry.decoderFor(struct, consumer1)).toBe(provider1);

    registry.reset();
    registry.registerModule(provider2);
    registry.registerModule(consumer2);

    expect(registry.decoderFor(struct, consumer2)).toBe(provider1);
  });

  it("the negative cache still short-circuits — the #3903 hot-path guarantee", () => {
    // `__extern_get` runs ~10k times per `run()`, and every host object it sees
    // is a NONE. That arm must not pay the retired-module re-probe.
    const registry = createCrossModuleStructOwners(() => true);
    const hostObject = {};
    const provider1 = fakeModule(new Set(), new Set());
    let consumerProbes = 0;
    const consumer1: Record<string, Function> = {
      __struct_field_names: () => {
        consumerProbes++;
        return "";
      },
    };
    registry.registerModule(provider1);
    registry.registerModule(consumer1);

    expect(registry.decoderFor(hostObject, consumer1)).toBeUndefined();
    const afterFirst = consumerProbes;
    for (let i = 0; i < 5; i++) expect(registry.decoderFor(hostObject, consumer1)).toBeUndefined();
    expect(consumerProbes).toBe(afterFirst);
  });

  it("a live cache entry is still answered without re-probing", () => {
    const registry = createCrossModuleStructOwners(() => true);
    const struct = {};
    let providerProbes = 0;
    const provider: Record<string, Function> = {
      __struct_field_names: () => {
        providerProbes++;
        return "year,month,day";
      },
    };
    const consumer = fakeModule(new Set(), new Set());
    registry.registerModule(provider);
    registry.registerModule(consumer);

    expect(registry.decoderFor(struct, consumer)).toBe(provider);
    const afterFirst = providerProbes;
    for (let i = 0; i < 5; i++) expect(registry.decoderFor(struct, consumer)).toBe(provider);
    expect(providerProbes).toBe(afterFirst);
  });
});
