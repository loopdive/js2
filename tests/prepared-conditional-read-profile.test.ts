// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  copyCallTargetProfile,
  preparedGuardedCallHeat,
  registerCallTargetProfile,
} from "../src/backend/wasmgc/program/call-target-profile.js";

it("keeps a read-only guarded edge through a physical type copy without granting inlining", () => {
  const source = { sourceId: "file", sourceSha256: "a".repeat(64) };
  const request = {
    ...source,
    unitId: "caller",
    value: 17,
    kind: "guarded" as const,
    targets: [
      { ...source, unitId: "recursive", hits: 41 },
      { ...source, unitId: "stale", sourceSha256: "b".repeat(64), hits: 500 },
      { ...source, unitId: "cold", hits: 1 },
      { ...source, unitId: "unproven", hits: 101 },
    ],
  };
  const types: never[] = [];
  const copy: never[] = [];
  const units = ["caller", "recursive", "stale", "cold", "unproven"];
  registerCallTargetProfile(
    types,
    {
      schema: "prepared-call-targets-v1",
      sites: [request, { ...request, kind: "unit", value: 18 }],
    },
    new Map(units.map((id) => [id, source])),
    (caller, value, target) => {
      expect([caller, value]).toEqual(["caller", 17]);
      return target === "unproven" ? undefined : { conditionalReadKey: "token" };
    },
  );
  copyCallTargetProfile(types, copy);
  const heat = preparedGuardedCallHeat(copy)?.get("caller");
  expect(heat?.size).toBe(1);
  expect(heat?.get(17)).toEqual(new Map([["recursive", { hits: 41, conditionalReadKey: "token" }]]));
});
