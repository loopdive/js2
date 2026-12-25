#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Compile the pinned acorn tarball to Wasm for the playground's AST explorer.
//
// The explorer parses the user's source with acorn ITSELF COMPILED BY js2wasm —
// not with a JS copy of acorn — so the panel is a live demonstration that the
// compiler handles a real 230 KB parser graph, not just snippets.
//
// Emits two files into website/public/acorn/:
//   acorn.wasm   the compiled module (standalone on the IR path: it needs no imports)
//   meta.json    provenance: acorn version, byte sizes, compile time.
//
// The artifacts are COMMITTED. Compiling acorn needs a multi-GB heap and
// minutes of CPU — too much for every `vite build`, and far too much for the
// browser. Refresh them deliberately:
//
//   node --max-old-space-size=6144 scripts/build-acorn-wasm.mjs
//
// `--check` re-compiles and reports whether the committed artifact is stale
// without writing anything.

import "./lib/direct-path.mjs";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { compile } from "../src/index.ts";
import { wrapExports } from "../src/runtime.ts";
import { setupAcorn } from "../tests/dogfood/setup-acorn.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "website", "public", "acorn");

const CHECK_ONLY = process.argv.includes("--check");

const { entryModulePath, version } = setupAcorn();
const source = readFileSync(entryModulePath, "utf-8");

console.log(`[acorn-wasm] compiling acorn@${version} (${source.length} bytes of JS) …`);

const t0 = performance.now();
const result = await compile(source, {
  fileName: "acorn.mjs",
  ir: true,
  target: "standalone",
  // acorn is plain pre-strict-mode JS; full semantic checking reports a wall of
  // legitimate-but-irrelevant diagnostics that abort the compile even though
  // codegen succeeds. Same setting every acorn dogfood harness uses (#3717).
  skipSemanticDiagnostics: true,
  // Ship the optimized binary — this is a download in every playground session
  // that opens the AST tab. Level 2 answers a smaller file than level 3, equally fast.
  optimize: 2,
});
const compileMs = Math.round(performance.now() - t0);

if (!result.success || !result.binary?.length) {
  console.error(`[acorn-wasm] compile FAILED after ${compileMs}ms`);
  for (const e of (result.errors ?? []).slice(0, 20)) {
    console.error(`  ${e.line}:${e.column} ${e.message}`);
  }
  process.exit(1);
}

// `success` means codegen finished, not that the bytes form a module. Refuse to
// publish an artifact the browser will reject at instantiation.
const module = await WebAssembly.compile(result.binary);

// The explorer passes no imports and calls exactly one export. A module that breaks either would only fail in the browser.
const imports = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
if (imports.length > 0) {
  console.error(`[acorn-wasm] the explorer passes no imports, but the module needs ${imports.join(", ")}`);
  process.exit(1);
}

const { parse } = wrapExports(await WebAssembly.instantiate(module));
const canary = parse?.("0", { ecmaVersion: 2022, sourceType: "module" });
if (canary?.body[0].expression.value !== 0) {
  console.error(`[acorn-wasm] the compiled parser answers ${JSON.stringify(canary)} for the program "0"`);
  process.exit(1);
}

const meta = {
  acornVersion: version,
  wasmBytes: result.binary.length,
  sourceBytes: source.length,
  compileMs,
  generatedAt: new Date().toISOString(),
};

const wasmPath = join(OUT_DIR, "acorn.wasm");
const metaPath = join(OUT_DIR, "meta.json");

console.log(
  `[acorn-wasm] compiled in ${(compileMs / 1000).toFixed(1)}s — ` +
    `${result.binary.length} bytes, ${result.errors?.length ?? 0} diagnostics`,
);

if (CHECK_ONLY) {
  // Compare the BINARY only. meta.json carries a timestamp, so it always differs.
  const stale = !existsSync(wasmPath) || Buffer.compare(readFileSync(wasmPath), Buffer.from(result.binary)) !== 0;
  console.log(
    stale ? "[acorn-wasm] STALE — committed artifact differs from a fresh compile" : "[acorn-wasm] up to date",
  );
  process.exit(stale ? 1 : 0);
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(wasmPath, result.binary);
writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

console.log(`[acorn-wasm] wrote ${wasmPath}`);
console.log(`[acorn-wasm] wrote ${metaPath}`);
