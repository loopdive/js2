// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run with node --max-old-space-size=12288 --stack-size=4000 --import tsx tests/dogfood/stylelint-lint.mjs
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { compileProject } from "../../src/index.ts";
import { packagePerfEntry } from "../../scripts/lib/npm-compat-driver-program.mjs";
import { renderHarnessThrownText } from "../../scripts/lib/wasm-exn-render.mjs";
import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import { getNpmCompatPerfSpec } from "./npm-compat-perf-specs.mjs";
import { packageEntryCompileOptions } from "./package-entry-harness.mjs";
import { UpstreamEmbedder } from "./upstream-embedder.mjs";

const setup = setupNpmCompatCatalogPackage("stylelint");
const { driverRoot, specifier } = packagePerfEntry(setup, getNpmCompatPerfSpec("stylelint"));
const expected = ["true|1|no-empty-source:error:1:1", "false|0|"];

// Only the numeric Wasm boundary needs type annotations. Both drivers run the same package and rule.
function driver(typed) {
  const num = typed ? ":number" : "";
  const entry = join(driverRoot, typed ? "lint.ts" : "lint.mjs");
  const source = `import stylelint from ${JSON.stringify(specifier)};
let answer = "";
export function start(mode${num})${num} {
  answer = "";
  stylelint.lint({
    code: mode ? "a { color: red; }" : "",
    config: { rules: { "no-empty-source": true } }
  }).then(result => {
    const warnings = result.results[0].warnings;
    answer = String(result.errored) + "|" + warnings.length + "|" +
      warnings.map(w => w.rule + ":" + w.severity + ":" + w.line + ":" + w.column).join(",");
  }, error => { answer = "rejected|" + String(error); });
  return 0;
}
export function size()${num} { return answer.length; }
export function unit(i${num})${num} { return answer.charCodeAt(i); }`;
  // The catalog owns this isolated directory and removes it on exit.
  writeFileSync(entry, source, { flag: "wx" });
  return entry;
}

async function check(api, mode, embedder) {
  const before = performance.now();
  api.start(mode);
  if (embedder) {
    assert.equal(await embedder.runUntil(() => api.size() > 0, 20000), "settled");
  } else {
    while (!api.size() && performance.now() - before < 20000) await setImmediate();
  }
  const elapsed = performance.now() - before;
  const length = api.size();
  assert.ok(length > 0 && length < 4096, "missing or excessive lint output");
  const text = Array.from({ length }, (_, i) => String.fromCharCode(api.unit(i))).join("");
  assert.equal(text, expected[mode]);
  return elapsed;
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted.at(sorted.length / 2 - 1) + sorted.at(sorted.length / 2)) / 2;
}

const node = await import(pathToFileURL(driver(false)).href);
const start = performance.now();
const result = await compileProject(driver(true), {
  ...packageEntryCompileOptions("stylelint", setup.privateFs),
  prefer: "quick-build",
  resolve: {
    dynamicEntries: [
      "./node_modules/stylelint/lib/formatters/jsonFormatter.mjs",
      "./node_modules/stylelint/lib/rules/no-empty-source/index.mjs",
    ],
  },
});
const built = performance.now();
if (!result.success) throw new Error(JSON.stringify(result.errors.slice(0, 5)));
const module = await WebAssembly.compile(result.binary);
const compiled = performance.now();
const embedder = new UpstreamEmbedder(module);
const instance = await WebAssembly.instantiate(module, embedder.imports);
embedder.attach(instance);
const initialized = performance.now();
const observations = [];
try {
  for (let round = 0; round < 32; round++) {
    for (const mode of round % 2 ? [1, 0] : [0, 1]) {
      const row = { mode, round };
      for (const side of round % 4 < 2 ? ["wasm", "node"] : ["node", "wasm"]) {
        row[side] = side === "node" ? await check(node, mode) : await check(instance.exports, mode, embedder);
      }
      observations.push(row);
    }
  }
} catch (error) {
  if (error instanceof WebAssembly.Exception)
    throw new Error(renderHarnessThrownText(error, instance), { cause: error });
  throw error;
}
const warm = expected.map((answer, mode) => {
  const rows = observations.filter((row) => row.mode === mode && row.round >= 8);
  return {
    answer,
    pairs: rows.length,
    nodeMs: median(rows.map((r) => r.node)),
    wasmMs: median(rows.map((r) => r.wasm)),
    medianPairedSpeed: median(rows.map((r) => r.node / r.wasm)),
  };
});
console.log(
  JSON.stringify(
    {
      version: setup.pin.version,
      bytes: result.binary.length,
      diagnostics: result.errors.length,
      compileMs: built - start,
      moduleMs: compiled - built,
      initMs: initialized - compiled,
      first: observations[0],
      warm,
      observations,
    },
    null,
    2,
  ),
);
