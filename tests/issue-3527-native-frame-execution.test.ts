// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as framePlanning from "../src/ir/program/prepared-frame-planning.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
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
