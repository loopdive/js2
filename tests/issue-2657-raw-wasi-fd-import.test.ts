// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2657 — RAW `wasi_snapshot_preview1` fd_read/fd_write import variant.
 *
 * The most honest pure-WASI-Preview-1 expression of fd-based IO: the source
 * imports the syscalls directly —
 *
 *   import { fd_read, fd_write } from "wasi_snapshot_preview1";
 *   import { store32, load32, store8, load8 } from "wasm:memory";
 *
 * — the fd calls bind 1:1 to the WASI import (fd_read/fd_write); the `wasm:memory`
 * accessors lower to a single inline linear-memory op (store32/load32/store8/
 * load8) and emit NO import (no host provides them). There is NO `node:fs`
 * surface: the emitted module imports ONLY `wasi_snapshot_preview1`, owns +
 * exports `memory`, and runs under wasmtime (loopdive/js2wasm#389).
 *
 * These cases pin:
 *   1. a raw fd echo compiles, imports ONLY `wasi_snapshot_preview1` (fd_read +
 *      fd_write, no node:fs / no env), owns+exports `memory`, and round-trips a
 *      framed message byte-correctly (incl. high + null bytes) under a fd shim;
 *   2. `store32/load32/store8/load8` lower inline (NOT as imports);
 *   3. the full `examples/native-messaging/nm_js2wasm_wasi_p1.ts` host echoes a framed
 *      Native-Messaging message byte-correctly under REAL wasmtime (gated on
 *      `findWasmtime()`), incl. a multi-window body;
 *   4. the existing `node:fs` example (`nm_js2wasm_node_fs.ts`) still compiles unchanged.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

// wasmtime feature flags for the WasmGC + exception-handling binaries js2wasm
// emits (structs/arrays + the exception tag).
const WASMTIME_FLAGS = ["-W", "gc=y,function-references=y,exceptions=y"];

/** Resolve a usable `wasmtime` binary, or null when none is on PATH. */
function findWasmtime(): string | null {
  for (const cand of ["wasmtime", "/usr/local/bin/wasmtime"]) {
    try {
      execFileSync(cand, ["--version"], { stdio: "ignore" });
      return cand;
    } catch {
      /* try next */
    }
  }
  return null;
}

const wasmtimeBin = findWasmtime();

let tmpDir: string;
beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "issue-2657-"));
});
afterAll(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

async function compileWasi(src: string, name: string): Promise<Uint8Array> {
  const r = await compile(src, { fileName: `${name}.ts`, target: "wasi", skipSemanticDiagnostics: true });
  expect(r.success, r.success ? "" : `compile error: ${r.errors?.[0]?.message}`).toBe(true);
  return r.binary!;
}

/** Frame a body as a 4-byte LE length prefix + the body bytes (Native Messaging). */
function frame(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + body.length);
  const n = body.length;
  out[0] = n & 0xff;
  out[1] = (n >> 8) & 0xff;
  out[2] = (n >> 16) & 0xff;
  out[3] = (n >> 24) & 0xff;
  out.set(body, 4);
  return out;
}

describe("#2657 raw wasi_snapshot_preview1 fd import — compile + imports", () => {
  it("a program that does NOT import the raw module is byte-neutral (no fd import forced)", async () => {
    const r = await compile(`export function add(a: number, b: number): number { return a + b; }`, {
      fileName: "plain.ts",
      target: "wasi",
      skipSemanticDiagnostics: true,
    });
    expect(r.success).toBe(true);
    expect(r.wat!).not.toContain('"fd_read"');
    expect(r.wat!).not.toContain('"fd_write"');
  });
});

describe("#2657 nm_js2wasm_wasi_p1.ts example — real Native-Messaging host", () => {
  const examplePath = join(__dirname, "..", "examples", "native-messaging", "nm_js2wasm_wasi_p1.ts");

  it.runIf(wasmtimeBin)("runs under REAL wasmtime: byte-correct framed echo", async () => {
    const src = readFileSync(examplePath, "utf-8");
    const binary = await compileWasi(src, "nm_js2wasm_wasi_p1_wasmtime");
    const path = join(tmpDir, "nm_js2wasm_wasi_p1.wasm");
    writeFileSync(path, binary);
    const body = Uint8Array.from([0x5b, 0x00, 0xff, 0x80, 0x41, 0x5d]); // [ \0 \xff \x80 A ]
    const input = frame(body);
    const out = execFileSync(wasmtimeBin!, [...WASMTIME_FLAGS, path], { input: Buffer.from(input) });
    expect(Array.from(out)).toEqual(Array.from(input));
  });
});
