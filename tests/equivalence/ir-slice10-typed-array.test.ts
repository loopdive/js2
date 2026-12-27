// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";

import { compileAndRun } from "./standalone-helpers.js";

describe("IR slice 10 — TypedArray through IR (#1169j, step B)", () => {
  it("(a) new Uint8Array(N) compiles and instantiates cleanly", async () => {
    const source = `
      export function run(): number {
        const a = new Uint8Array(8);
        return a.length;
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(8);
  });

  it("(b) new Int32Array(N) — different element type", async () => {
    const source = `
      export function run(): number {
        const a = new Int32Array(4);
        return a.length;
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(4);
  });

  it("(c) new Float64Array(N) — float element type", async () => {
    const source = `
      export function run(): number {
        const a = new Float64Array(3);
        return a.length;
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(3);
  });

  it("(d) arr[i] read on Uint8Array (element index 0)", async () => {
    const source = `
      export function run(): number {
        const a = new Uint8Array(4);
        return a[0];
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(0); // newly-allocated Uint8Array starts at 0
  });

  it("(e) arr[i] = v write then read round-trips", async () => {
    const source = `
      export function run(): number {
        const a = new Uint8Array(4);
        a[2] = 42;
        return a[2];
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(42);
  });
});
