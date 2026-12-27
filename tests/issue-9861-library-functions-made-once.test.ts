// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9861) A program on a compiled library takes the functions of js2's own library texts from it, unmade. */
import { afterAll, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";

const checksItself = preparedValidationEnabled();
afterAll(() => setPreparedValidation(checksItself));

const signature = { params: [], results: [{ kind: "f64" as const }] };
const definition = { locals: [], body: [{ op: "f64.const" as const, value: 1 }] };

function library() {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const token = tx.reserveFunction("shared", "shared", signature);
  tx.freezeReservations();
  expect(tx.fillsFromLibrary(token)).toBe(false);
  tx.fillFunction(token, definition);
  tx.seal();
  return tx.prefix();
}

function programOn(prefix: ReturnType<typeof library>) {
  const tx = new PhysicalModuleReservations(createEmptyModule(), "gc", prefix);
  const shared = tx.reserveFunction("shared", "shared", signature);
  const own = tx.reserveFunction("own", "own", signature, "program");
  tx.freezeReservations();
  return { tx, shared, own };
}

it("counts what the library carries as filled, and nothing else", () => {
  setPreparedValidation(false);
  const { tx, shared, own } = programOn(library());
  expect(tx.fillsFromLibrary(shared)).toBe(true);
  expect(tx.fillsFromLibrary(own)).toBe(false);
  tx.fillFunction(own, definition);
  expect(() => tx.seal()).not.toThrow();
});

it("has every body made and compared where the compiler checks itself", () => {
  setPreparedValidation(true);
  const { tx, shared } = programOn(library());
  expect(tx.fillsFromLibrary(shared)).toBe(false);
  expect(() => tx.fillFunction(shared, { locals: [], body: [{ op: "f64.const", value: 2 }] })).toThrow("another body");
});
