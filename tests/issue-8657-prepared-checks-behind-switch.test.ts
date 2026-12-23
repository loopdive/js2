// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8657 — Prepared self-checks that used to ignore JS2WASM_VALIDATE_PREPARED: with the switch on each still refuses
// altered compiler data, with the switch off it is skipped.
import { afterEach, describe, expect, it } from "vitest";
import { requireNativeBuiltinFunctionRequests } from "../src/backend/wasmgc/resources/native-builtin-function-requests.js";
import { asAllocSiteId } from "../src/ir/core/nodes.js";
import { planNativePromiseInventoryPreflight } from "../src/ir/prepared-program/program-native-async-resources.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { replayOptions } from "./helpers/ir-whole-program-replay.js";
import { builtinFunctionFixture } from "./helpers/native-builtin-functions.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

const atStart = preparedValidationEnabled();
afterEach(() => setPreparedValidation(atStart));

describe("#8657 — self-checks behind the switch", () => {
  it("the Promise preflight validates the whole program only when on", () => {
    const options = { ...replayOptions("wasmgc", "standalone"), numberFormat: { integerBeforeScratch: true } };
    const program = requireProgram(
      prepareWholeIrProgram({
        ...sourceInput({ "./entry.ts": "export function run(): number { return 42; }" }),
        policy: { backend: "wasmgc", target: "standalone" },
      }),
    );
    // A site whose encoding fact is empty: the demand census accepts it, only the whole-program validation refuses it.
    const id = asAllocSiteId(program.allocations.size);
    const site = { id, kind: "string" as const, type: { kind: "string" as const } };
    const allocations = {
      size: id + 1,
      entries: [...program.allocations.entries, { state: "live" as const, site }],
      metadata: [...program.allocations.metadata, { id, entries: [["encoding", undefined] as const] }],
    };
    const altered = { ...program, allocations } as typeof program;
    const preflight = () =>
      planNativePromiseInventoryPreflight(altered, options, altered.runtime[0]!, undefined, undefined);
    setPreparedValidation(true);
    expect(preflight).toThrow(/stale encoding/);
    setPreparedValidation(false);
    expect(preflight()).toEqual({ kind: "not-required" });
  });

  it("an issued builtin request is proved again only when on; its owner is checked always", () => {
    const f = builtinFunctionFixture(false, false);
    (f.requirements as { key: string }).key += ":stale";
    const require = () => requireNativeBuiltinFunctionRequests(f.tx, f.requests);
    setPreparedValidation(true);
    expect(require).toThrow("stale builtin requirements");
    setPreparedValidation(false);
    expect(require()).toBe(f.requests);
    expect(() => requireNativeBuiltinFunctionRequests(f.tx, { ...f.requests })).toThrow("foreign or copied");
  });
});
