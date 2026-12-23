// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8542 — emission plans the physical setup a second time only as a self-check: a planner that answers differently
// for the same accepted inputs is refused with the switch on, and a production compile does not ask it again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptPreparedIrProgram, emitAcceptedIrProgram } from "../src/ir/prepared-program/program-consumer.js";
import { planPhysicalSetup } from "../src/ir/prepared-program/program-physical-plan.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

vi.mock("../src/ir/prepared-program/program-physical-plan.js", async (importOriginal) => {
  const planner = await importOriginal<typeof import("../src/ir/prepared-program/program-physical-plan.js")>();
  return { ...planner, planPhysicalSetup: vi.fn(planner.planPhysicalSetup) };
});

function accepted() {
  const target = { backend: "wasmgc", target: "standalone" } as const;
  const program = requireProgram(
    prepareWholeIrProgram({
      ...sourceInput({ "./entry.ts": `export function run(a: number): number { return a + 1; }` }),
      policy: {
        ...target,
        stringConst: { storage: "native" },
        stringConcat: { concat: "native" },
        numberBoundary: { box: "native", unbox: "native" },
      },
      nativeStringValueProjection: "standalone-native",
    }),
  );
  const result = acceptPreparedIrProgram(program, target);
  if (result.kind !== "accepted") throw new Error(JSON.stringify(result));
  return result;
}

describe("#8542 — the second physical plan of an emission", () => {
  const planner = vi.mocked(planPhysicalSetup);
  const configured = preparedValidationEnabled();
  beforeEach(() => {
    planner.mockClear();
  });
  afterEach(() => setPreparedValidation(configured));

  /** The planner's next answer has another start adapter than its last one. */
  const answerDifferently = () => {
    const last = planner.mock.results.at(-1)!.value as Extract<
      ReturnType<typeof planPhysicalSetup>,
      { kind: "planned" }
    >;
    const { startup } = last.plan;
    const adapter = startup.adapter === "none" ? "wasm-start" : "none";
    planner.mockReturnValueOnce({ ...last, plan: { ...last.plan, startup: { ...startup, adapter } } });
  };

  it("is compared with the accepted one where the self-checks run", () => {
    setPreparedValidation(true);
    const same = accepted();
    expect(() => emitAcceptedIrProgram(same)).not.toThrow();
    expect(planner).toHaveBeenCalledTimes(2);
    const other = accepted();
    answerDifferently();
    expect(() => emitAcceptedIrProgram(other)).toThrow("no longer plan the accepted physical setup");
  });

  it("is not made in a production compile", () => {
    setPreparedValidation(false);
    const program = accepted();
    expect(() => emitAcceptedIrProgram(program)).not.toThrow();
    expect(planner).toHaveBeenCalledTimes(1);
  });
});
