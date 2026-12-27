// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import * as publicPlanner from "../src/ir/prepared-program/program-physical-plan.js";
import * as directAsyncResources from "../src/ir/prepared-program/program-native-async-resources.js";

it("preserves the existing planner exports as direct async-resource function identities", () => {
  for (const name of [
    "planNativePromiseResources",
    "planPreparedNativeDelayCombinatorResources",
    "reservePreparedNativeDelayCombinatorResources",
    "preparedNativeDelayCombinatorReservationInventory",
  ] as const) {
    expect(publicPlanner[name]).toBe(directAsyncResources[name]);
  }
});

it("tracks relocated source admission as explicit mixed debt without clean activation", () => {
  const policy = JSON.parse(readFileSync(new URL("../scripts/compiler-boundaries.json", import.meta.url), "utf8"));
  const path = "src/ir/prepared-program/program-native-async-resources.ts";
  const row = classify(policy, path);
  expect(row).toMatchObject({
    state: "unmigrated",
    layer: "mixed-needs-split",
    destination: "backend-wasmgc",
    owner: "3518-coordinator",
  });
  expect(row.nextBoundary).toContain("program-validation.ts");
  expect(policy.layers.some((layer: { entries?: string[] }) => layer.entries?.includes(path))).toBe(false);
  expect(policy.activationHistory.some((row: { entries: string[] }) => row.entries.includes(path))).toBe(false);
});
import { classify } from "../scripts/check-compiler-boundaries.mjs";

afterEach(async () => {});
