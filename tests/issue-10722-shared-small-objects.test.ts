// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10722) What all instructions of an intrinsic or an allocation have in common is one object, not one for each.
import { afterEach, expect, it } from "vitest";
import { collectNativeStringValueDemands, projectedOfKind } from "../src/ir/program/native-string-value-demands.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import type { PreparedIrProgram } from "../src/ir/program/prepared-contracts.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

let unsubscribe = () => {};
afterEach(() => unsubscribe());

it("shares the provider of an intrinsic and the evidence of a literal", async () => {
  let program: PreparedIrProgram | undefined;
  unsubscribe = subscribePreparedIrProgram((event) => (program = event.program));
  const source = 'export function f(a) { a.x = "one"; a.y = "two"; a.z = [1, a, "one"]; return a.x + a.y + a[a.z]; }';
  const result = await compileMultiAfterRpc({ "main.js": source }, "main.js", {
    target: "standalone",
    allowJs: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.success).toBe(true);
  const demands = collectNativeStringValueDemands(program!, program!.runtime[0]!);
  const intrinsics = [...projectedOfKind(demands, ["intrinsic"])].map(({ instruction }) => instruction);
  const used = new Set(intrinsics.map(({ id }) => id));
  expect(intrinsics.length).toBeGreaterThan(used.size);
  expect(new Set(intrinsics.map(({ provider }) => provider)).size).toBe(used.size);
  const literals = demands.literals.flatMap((row) => (row.kind === "string.const" ? [row] : []));
  const allocations = new Set(literals.map(({ instruction }) => instruction.alloc));
  expect(literals.length).toBeGreaterThan(allocations.size);
  expect(new Set(literals.map(({ allocation }) => allocation)).size).toBe(allocations.size);
});
