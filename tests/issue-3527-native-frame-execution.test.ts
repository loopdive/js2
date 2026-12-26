// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { sourceInput, requireProgram } from "./helpers/typed-program-fixtures.js";
import * as framePlanning from "../src/ir/program/prepared-frame-planning.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

const policy = {
  backend: "wasmgc",
  target: "standalone",
  stringConst: { storage: "native" },
  stringConcat: { concat: "native" },
  numberBoundary: { box: "native", unbox: "native" },
} as const;
const sources = {
  two: "export async function run(seed:number):Promise<number>{const first=await seed; const second=await first; return second;}",
  live: "export async function run(seed:number, other:number):Promise<number>{const first=await seed; await other; return first;}",
};
const programs = new Map<string, ReturnType<typeof requireProgram>>();
afterEach(() => vi.restoreAllMocks());
beforeAll(() => {
  vi.stubEnv("JS2WASM_IR_GVN", "0");
  try {
    for (const [name, source] of Object.entries(sources))
      programs.set(name, requireProgram(prepareWholeIrProgram({ ...sourceInput({ "./entry.ts": source }), policy })));
  } finally {
    vi.unstubAllEnvs();
  }
});
describe("source-owned native async frame materialization (kernel integration)", () => {
  it("(#8728) a production compile of a generator program plans its frame once", async () => {
    const planFrame = vi.spyOn(framePlanning, "planFrame");
    setPreparedValidation(false);
    try {
      const result = await compileAfterRpc("function* g() { yield 1; }\ng();", preparedOptions());
      expect(result.success, result.errors[0]?.message).toBe(true);
    } finally {
      setPreparedValidation(true);
    }
    expect(planFrame).toHaveBeenCalledTimes(1);
  });
});
