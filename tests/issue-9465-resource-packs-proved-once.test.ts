// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9465 — what a compile no longer proves twice is still refused: a resource pack's changed plan with the self-checks
// on, a foreign pack, an undeclared function value and an altered provider always.
import { afterEach, describe, expect, it } from "vitest";
import { requireNativeStringCreateReservations } from "../src/backend/wasmgc/resources/native-string-create.js";
import { numberFormatRadixSupportDeclarations } from "../src/ir/program/formatter-support.js";
import {
  SEMANTIC_CALLABLE_RUNTIME_PROVIDERS,
  semanticCallableProviderMismatch,
} from "../src/ir/runtime/callable-declarations.js";
import { RUNTIME_PROVIDERS, RuntimeManifestBuilder } from "../src/ir/runtime/manifest.js";
import { createEmptyModule } from "../src/ir/types.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import type { IrSourceId } from "../src/shared/contracts/ir-identity.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { stringCreateFixture } from "./helpers/native-string-create-fixture.js";

const atStart = preparedValidationEnabled();
afterEach(() => setPreparedValidation(atStart));
const policy = { target: "standalone", backend: "wasmgc", stringConst: { storage: "native" } } as const;

describe("#9465 — proved once, still refused", () => {
  it("a resource pack's plan is compared again only when on; its owner is checked always", () => {
    const f = stringCreateFixture(false, false, 2, true);
    (f.createPlan as { initialCapacity: number }).initialCapacity = 4;
    const require = (pack = f.create) => requireNativeStringCreateReservations(f.tx, pack, f.createDependencies);
    setPreparedValidation(true);
    expect(() => require()).toThrow("changed declaration");
    setPreparedValidation(false);
    expect(require()).toBe(f.create);
    expect(() => require({ ...f.create })).toThrow("foreign");
  });

  it.each([true, false])("an undeclared function value is refused at the seal (self-checks %s)", (on) => {
    setPreparedValidation(on);
    const signature = { params: [], results: [] };
    const sealed = (declare: boolean) => {
      const tx = new PhysicalModuleReservations(createEmptyModule());
      const target = tx.reserveFunction("target", "target", signature);
      const caller = tx.reserveFunction("caller", "caller", signature);
      tx.freezeReservations();
      tx.fillFunction(target, { locals: [], body: [] });
      tx.fillFunction(caller, { locals: [], body: [{ op: "ref.func", funcIdx: target.handle }, { op: "drop" }] });
      if (declare) tx.declareFunctionReference(target);
      return tx.seal();
    };
    expect(() => sealed(false)).toThrow("undeclared ref.func target 0 in caller");
    expect(sealed(true).completedFunctions).toBe(2);
  });

  it.each([true, false])("the catalogue agrees with itself, an altered provider is refused (self-checks %s)", (on) => {
    setPreparedValidation(on);
    for (const provider of RUNTIME_PROVIDERS) expect(semanticCallableProviderMismatch(provider)).toBeUndefined();
    expect(() => new RuntimeManifestBuilder(policy).freeze()).not.toThrow();
    const altered = { ...SEMANTIC_CALLABLE_RUNTIME_PROVIDERS[0]!, supportedBackends: ["linear"] as const };
    const others = RUNTIME_PROVIDERS.filter((provider) => provider.id !== altered.id);
    expect(() => new RuntimeManifestBuilder(policy, { providers: [...others, altered] }).freeze()).toThrow("mismatch");
    const registered = new RuntimeManifestBuilder(policy, { providers: others });
    registered.registerProvider(altered);
    expect(() => registered.freeze()).toThrow("mismatch");
  });

  it("the formatter's declarations belong to the source asked for", () => {
    const [first, second] = ["source:first", "source:second"] as IrSourceId[];
    const declared = numberFormatRadixSupportDeclarations(first!);
    expect(Object.isFrozen(declared.kernels[0].params)).toBe(true);
    expect(numberFormatRadixSupportDeclarations(second!).ownerUnitId).not.toBe(declared.ownerUnitId);
    expect(numberFormatRadixSupportDeclarations(first!)).toEqual(declared);
  });
});
