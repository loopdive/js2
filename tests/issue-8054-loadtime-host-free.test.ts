// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #8054 slice 2 — the loadtime assets are Prepared modules. `scripts/lib/host-free-wasm.mjs` is the one way to load
 * them (the size generator publishes it as `loadtime/runtime.js`), and the browser runtime page measures every entry
 * through it: no JS-host imports, `__module_init` run, DOM entries come back as rows paused until #8053, and an entry
 * the size generator could not compile comes back as a failed row.
 */

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { instantiateHostFree, instantiateKernel } from "../scripts/lib/host-free-wasm.mjs";
import { compilePreparedBenchmark, stripTypes, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const ROOT = resolve(import.meta.dirname, "..");
const KERNEL = `export function bench_sum(): number {
  let total = 0;
  for (let i = 0; i < 1000; i++) total = (total + i) | 0;
  return total;
}
`;

async function kernelBinary(): Promise<Uint8Array> {
  const build = await compilePreparedBenchmark(
    typedEntryProgram(stripTypes(KERNEL), [{ name: "bench_sum", arity: 0 }]),
    {
      target: "standalone",
    },
  );
  if (!build.ok) throw new Error(build.error);
  return build.binary;
}

describe("#8054 host-free loadtime runtime", () => {
  it("instantiates from bytes and from a streamed response, with no imports", async () => {
    const binary = await kernelBinary();
    expect(WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource))).toEqual([]);
    expect((await instantiateKernel(binary, "bench_sum"))()).toBe(499500);
    const streamed = await instantiateHostFree(
      new Response(binary as BodyInit, { headers: { "content-type": "application/wasm" } }),
    );
    expect((streamed.exports.bench_sum as () => number)()).toBe(499500);
    // A server that sends the wrong MIME type rules streaming out; the bytes still load.
    const plain = await instantiateHostFree(new Response(binary as BodyInit));
    expect((plain.exports.bench_sum as () => number)()).toBe(499500);
  }, 60_000);

  it("runs the module's top-level code before returning it", async () => {
    let initialised = 0;
    const fake = {
      exports: {
        __module_init: () => {
          initialised++;
        },
      },
    };
    const instantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = (async () => ({ instance: fake })) as unknown as typeof WebAssembly.instantiate;
    try {
      expect(await instantiateHostFree(new Uint8Array())).toBe(fake);
    } finally {
      WebAssembly.instantiate = instantiate;
    }
    expect(initialised).toBe(1);
  });
});

describe("#8054 browser runtime page", () => {
  const site = mkdtempSync(resolve(tmpdir(), "issue-8054-runtime-page-"));
  afterAll(() => rmSync(site, { recursive: true, force: true }));

  it("measures host-free entries and keeps paused and failed entries as rows", async () => {
    const results = resolve(site, "benchmarks", "results");
    mkdirSync(resolve(results, "loadtime"), { recursive: true });
    copyFileSync(resolve(ROOT, "scripts/lib/host-free-wasm.mjs"), resolve(results, "loadtime", "runtime.js"));
    writeFileSync(resolve(results, "loadtime", "sum.wasm"), await kernelBinary());
    writeFileSync(resolve(results, "loadtime", "sum.mjs"), stripTypes(KERNEL));
    writeFileSync(
      resolve(results, "loadtime-benchmarks.json"),
      JSON.stringify({
        benchmarks: [
          {
            name: "sum",
            path: "examples/sum.ts",
            exportName: "bench_sum",
            jsUrl: "loadtime/sum.mjs",
            wasmUrl: "loadtime/sum.wasm",
          },
          { name: "dom", path: "examples/dom.ts", pausedUntil: "#8053" },
          { name: "refused", path: "examples/refused.ts", status: "failed", error: "Prepared path refused" },
        ],
      }),
    );
    // The page reads `window`, `document`, `location` and `fetch`; files stand in for the server.
    const page = resolve(site, "benchmarks", "runtime-benchmark.mjs");
    copyFileSync(resolve(ROOT, "website/public/benchmarks/runtime-benchmark.js"), page);
    const { readFile } = await import("node:fs/promises");
    const saved = { window: globalThis.window, document: globalThis.document, location: globalThis.location };
    const savedFetch = globalThis.fetch;
    Object.assign(globalThis, {
      window: globalThis,
      document: { getElementById: () => null, body: { style: {} } },
      location: { href: pathToFileURL(resolve(site, "benchmarks", "runtime-benchmark.html")).href },
    });
    globalThis.fetch = (async (url: string | URL) => {
      const bytes = await readFile(new URL(String(url).split("?")[0]!));
      return new Response(bytes);
    }) as typeof fetch;
    try {
      const { runBrowserRuntimeBenchmarks } = await import(pathToFileURL(page).href);
      const rows = await runBrowserRuntimeBenchmarks();
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ name: "sum", path: "examples/sum.ts", runtimeEnvironment: "browser" });
      expect(rows[0].wasmUs).toBeGreaterThan(0);
      expect(rows[0].jsUs).toBeGreaterThan(0);
      expect(rows[1]).toEqual({ name: "dom", path: "examples/dom.ts", pausedUntil: "#8053" });
      expect(rows[2]).toEqual({
        name: "refused",
        path: "examples/refused.ts",
        status: "failed",
        error: "Prepared path refused",
      });
    } finally {
      globalThis.fetch = savedFetch;
      Object.assign(globalThis, saved);
    }
  }, 120_000);
});
