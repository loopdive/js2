import { describe, expect, it, vi } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
  requireNativeStringLiteral,
  requireCompletedNativeStringLiterals,
  nativeStringLiteralReservationInventory,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import { selectNativeStringLiteral } from "../src/runtime/wasmgc/values/string-literal-bodies.js";

function fixture(oversized = false) {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const pack = reserveNativeStringLiteralResources(tx, {
    key: "completion",
    utf8Storage: true,
    literals: [
      { value: "", encoding: "utf8-guaranteed" },
      { value: "", encoding: "wtf16" },
      ...(oversized ? [{ value: "x".repeat(20001), encoding: "wtf16" as const }] : []),
    ],
  });
  return { tx, pack };
}

describe("native string producer completion", () => {
  it("selects UTF16 empty identity even when UTF8 is demanded first", () => {
    const { tx, pack } = fixture();
    const utf8 = requireNativeStringLiteral(tx, pack, "", "utf8-guaranteed");
    const utf16 = requireNativeStringLiteral(tx, pack, "", "wtf16");
    expect(utf8).not.toBe(utf16);
    expect(utf16).toBe(pack.literals[1]);
    expect(requireNativeStringLiteral(tx, pack, "")).toBe(utf8);
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, pack);
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
  });
  it("only exposes requested storage keys alongside oversized private chunks", () => {
    const tx = new PhysicalModuleReservations(createEmptyModule());
    const chunk = "x".repeat(10000);
    const pack = reserveNativeStringLiteralResources(tx, {
      key: "strings",
      utf8Storage: true,
      literals: [{ value: chunk + "x" }, { value: chunk, encoding: "ascii" }, { value: "x", encoding: "wtf16" }],
    });
    const census = nativeStringLiteralReservationInventory(tx, pack);
    expect(census.globals.some(({ cacheKey }) => cacheKey === selectNativeStringLiteral(false, false, chunk).key)).toBe(
      true,
    );
    expect(requireNativeStringLiteral(tx, pack, chunk)).toBe(pack.literals[1]);
    expect(requireNativeStringLiteral(tx, pack, chunk, "utf8-guaranteed")).toBe(pack.literals[1]);
    expect(() => requireNativeStringLiteral(tx, pack, chunk, "wtf16")).toThrow("missing literal");
    expect(requireNativeStringLiteral(tx, pack, "x", "wtf16")).toBe(pack.literals[2]);
  });

  it("rejects unfilled resources before accepting their genuine fill", () => {
    const { tx, pack } = fixture();
    expect(() => requireCompletedNativeStringLiterals(tx, pack)).toThrow("incomplete");
    tx.freezeReservations();
    expect(() => requireCompletedNativeStringLiterals(tx, pack)).toThrow("incomplete");
    fillNativeStringLiteralResources(tx, pack);
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
  });
  it("rejects copied owners and foreign ledgers after a genuine positive", () => {
    const { tx, pack } = fixture();
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, pack);
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
    expect(() => requireCompletedNativeStringLiterals(tx, { ...pack })).toThrow("forged");
    expect(() => requireCompletedNativeStringLiterals(fixture().tx, pack)).toThrow("foreign");
  });
  it("rejects altered completed globals", () => {
    const { tx, pack } = fixture();
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, pack);
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
    const binding = requireNativeStringLiteral(tx, pack, "", "wtf16");
    if (binding.kind !== "global") throw Error("expected actual empty global");
    binding.global.object.init = [];
    expect(() => tx.seal()).toThrow("altered completed global");
  });
  it("authenticates all issued tokens, including private chunks, at completion", () => {
    const { tx, pack } = fixture(true);
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, pack);
    const inventory = nativeStringLiteralReservationInventory(tx, pack);
    const checked = vi.spyOn(tx, "assertPhysicalIndexToken");
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
    expect(new Set(checked.mock.calls.map(([token]) => token))).toEqual(
      new Set([
        ...pack.types,
        ...inventory.globals.map(({ global }) => global),
        ...inventory.functions.flatMap((row) => [row.function, row.flatGlobal]),
      ]),
    );
  });

  it.each(["reserving", "foreign", "forged"] as const)("refuses a %s index assertion", (kind) => {
    const { tx, pack } = fixture();
    const authentic = pack.types[0]!;
    if (kind !== "reserving") {
      tx.freezeReservations();
      expect(tx.assertPhysicalIndexToken(authentic)).toBeUndefined();
    }
    const token = kind === "foreign" ? fixture().pack.types[0]! : kind === "forged" ? { ...authentic } : authentic;
    expect(() => tx.assertPhysicalIndexToken(token)).toThrow(
      kind === "reserving" ? "physical index requested in reserving" : "foreign or forged",
    );
    expect(tx.state).toBe("failed");
  });

  it("rejects altered oversized literal bodies", () => {
    const { tx, pack } = fixture(true);
    tx.freezeReservations();
    fillNativeStringLiteralResources(tx, pack);
    expect(requireCompletedNativeStringLiterals(tx, pack)).toBe(pack);
    const binding = pack.literals[2]!;
    if (binding.kind !== "callable") throw Error("expected actual oversized helper");
    binding.function.object.body = [];
    expect(() => tx.seal()).toThrow("altered completed function");
  });
});
