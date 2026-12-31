// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3523 — a WASI program starts exactly once, whether `_start` or one of its exports is called first. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/** One initialized top-level binding. */
const SHAPE_B = `let v = 7;
export function test(): number { return v; }`;

/** A binding that the start-up also assigns. */
const SHAPE_C = `let total = 0;
total = total + 1;
export function test(): number { return total; }`;

/** Two functions that read it. */
const SHAPE_C_TWO_EXPORTS = `let total = 0;
total = total + 1;
export function readA(): number { return total; }
export function readB(): number { return total; }`;

/** A host whose calls all succeed and do nothing. */
const HOST = new Proxy({}, { get: () => () => 0 });

async function instantiateWasi(src: string): Promise<{
  exports: Record<string, unknown>;
  exportNames: readonly string[];
}> {
  const r = await compile(src, { fileName: "test.ts", target: "wasi" });
  expect(r.success, r.success ? "" : `compile error: ${r.errors?.[0]?.message}`).toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, { wasi_snapshot_preview1: HOST });
  const exports = instance.exports as Record<string, unknown>;
  return { exports, exportNames: Object.keys(exports) };
}

describe("#3523 — start of a WASI program", () => {
  it("α shape (b): a direct export call without _start sees the initialized binding", async () => {
    const { exports } = await instantiateWasi(SHAPE_B);
    expect((exports.test as () => number)()).toBe(7);
  });

  it("α shape (c): a direct export call without _start sees the assigned value", async () => {
    const { exports } = await instantiateWasi(SHAPE_C);
    expect((exports.test as () => number)()).toBe(1);
  });

  it("β shape (c): _start() then an export initializes exactly once", async () => {
    const { exports } = await instantiateWasi(SHAPE_C);
    expect(typeof exports._start).toBe("function");
    (exports._start as () => void)();
    // A second init would run `total = total + 1` again and read 2.
    expect((exports.test as () => number)()).toBe(1);
  });

  it("β shape (c): repeated _start() calls still initialize exactly once", async () => {
    const { exports } = await instantiateWasi(SHAPE_C);
    (exports._start as () => void)();
    (exports._start as () => void)();
    expect((exports.test as () => number)()).toBe(1);
  });

  it("γ shape (c): two distinct exports initialize exactly once between them", async () => {
    const { exports } = await instantiateWasi(SHAPE_C_TWO_EXPORTS);
    expect((exports.readA as () => number)()).toBe(1);
    expect((exports.readB as () => number)()).toBe(1);
    // And in the other order, on a fresh instance.
    const second = await instantiateWasi(SHAPE_C_TWO_EXPORTS);
    expect((second.exports.readB as () => number)()).toBe(1);
    expect((second.exports.readA as () => number)()).toBe(1);
  });

  it("publishes `_start` and never a `__module_init` export alias", async () => {
    for (const src of [SHAPE_B, SHAPE_C, SHAPE_C_TWO_EXPORTS]) {
      const { exportNames } = await instantiateWasi(src);
      expect(exportNames).toContain("_start");
      expect(exportNames).not.toContain("__module_init");
    }
  });

  it("wires no wasm start section — `_start` is the sole WASI startup adapter", async () => {
    const r = await compile(SHAPE_C, { fileName: "test.ts", target: "wasi" });
    expect(r.success).toBe(true);
    // Section id 8 is the wasm `start` section. Scan the top-level section
    // sequence rather than the raw bytes so a coincidental 0x08 in a payload
    // cannot make this pin vacuous.
    expect(topLevelSectionIds(r.binary!)).not.toContain(8);
  });
});

/** Top-level wasm section ids, in module order. */
function topLevelSectionIds(binary: Uint8Array): number[] {
  const ids: number[] = [];
  let offset = 8; // magic + version
  while (offset < binary.length) {
    const id = binary[offset]!;
    offset += 1;
    let size = 0;
    let shift = 0;
    for (;;) {
      const byte = binary[offset]!;
      offset += 1;
      size |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    ids.push(id);
    offset += size;
  }
  return ids;
}
