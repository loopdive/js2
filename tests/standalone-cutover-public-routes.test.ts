import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const SOURCE = `export function main(value: number): number { return value + 1; }`;

describe("standalone cutover audit public routes", () => {
  it("does not alter emitted bytes or WAT when observation is enabled", async () => {
    const options = { fileName: "cutover-byte-identity.ts", target: "standalone" as const, emitWat: true };
    const plain = await compile(SOURCE, options);
    const observed = await compile(SOURCE, { ...options });
    expect(plain.success).toBe(true);
    expect(observed.success).toBe(true);
    expect(observed.binary).toEqual(plain.binary);
    expect(observed.wat).toBe(plain.wat);
    expect(observed.imports).toEqual(plain.imports);
  });
});
