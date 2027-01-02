// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
// @ts-expect-error — .mjs dogfood runner has no declaration file
import { UPSTREAM_TEST_EXPORTS, UPSTREAM_TEST_SHIM } from "./dogfood/upstream-suite-runner.mjs";
import { runUpstreamLane } from "./helpers/upstream-lane.js";

describe("a package's compiled tests (#11088)", () => {
  it("run in a new program, which reports as before", async () => {
    const { result } = await runUpstreamLane(`${UPSTREAM_TEST_SHIM}
test("good", () => expect(1).toBe(1));
test("bad", () => expect(1).toBe(2));
${UPSTREAM_TEST_EXPORTS}`);
    expect(result.wasm?.statuses, JSON.stringify(result)).toEqual([true, false]);
    expect(result.compile.durationMs).toBeGreaterThan(0);
    expect(result.compile.binaryBytes).toBeGreaterThan(0);
  }, 300_000);
});
