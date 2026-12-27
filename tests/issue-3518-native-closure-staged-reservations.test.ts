import { describe, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  declareNativeClosureResources,
  reserveNativeClosureResourcesPrefix,
  requireNativeClosureReservations,
  type NativeClosureRequirements,
} from "../src/backend/wasmgc/resources/native-closures.js";

function requests(cachedDelay = false): NativeClosureRequirements {
  return {
    startingClosureCounter: 4,
    referenceTypes: [],
    requests: [
      ...(cachedDelay
        ? [
            {
              kind: "signature" as const,
              id: "earlier-zero",
              params: [],
              results: [],
              allocationMode: "support" as const,
            },
          ]
        : []),
      { kind: "signature", id: "settle", params: [{ kind: "externref" }], results: [], allocationMode: "ordinary" },
      { kind: "metadata", id: "settle-meta", signatureId: "settle", key: "promise:settle", name: "", length: 1 },
      { kind: "signature", id: "delay", params: [], results: [], allocationMode: "host-one-shot" },
    ],
  };
}
function declaration(input: NativeClosureRequirements) {
  // This fixture's complete population has only scalar parameters, never physical references.
  const scalar = (type: ValType) => {
    if (type.kind === "ref" || type.kind === "ref_null") throw new Error("fixture scalar required");
    return type;
  };
  return declareNativeClosureResources({
    startingClosureCounter: input.startingClosureCounter,
    requests: input.requests.map((request) =>
      request.kind === "metadata"
        ? request
        : { ...request, params: request.params.map(scalar), results: request.results.map(scalar) },
    ),
    referenceTypeKeys: [],
  });
}
function prefix(input = requests(), cut = input.requests.length - 1) {
  const module = createEmptyModule(),
    tx = new PhysicalModuleReservations(module),
    plan = declaration(input);
  const pack = reserveNativeClosureResourcesPrefix(tx, input, plan, cut);
  return { module, tx, input, plan, pack };
}

describe("one issued closure owner across genuine Promise reservations", () => {
  it("still checks live requests when the issued immutable plan was authenticated at reservation", () => {
    const { tx, input, pack } = prefix(requests(), 3);
    expect(requireNativeClosureReservations(tx, pack)).toBe(pack);
    Object.assign(input.requests[1]!, { name: "changed" });
    expect(() => requireNativeClosureReservations(tx, pack)).toThrow("stale closure request sequence");
  });
});
