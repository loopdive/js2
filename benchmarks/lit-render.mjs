// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx benchmarks/lit-render.mjs
// Add --element to mount in a section beside an unrelated sibling.
// Measure an actual page update. The npm directive benchmark has no DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compilePreparedBenchmark, stripTypes } from "../src/benchmarks/prepared-compile.ts";
import { createTestPage, installReactTestEnvironment } from "../tests/dogfood/react-test-environment.mjs";
import { loadLitUpstreamSuitePin } from "../tests/dogfood/setup-lit-upstream-suite.mjs";
import { setupPinnedPackage } from "../tests/dogfood/setup-pinned-package.mjs";
import { startOnPage } from "./page.ts";

const pin = loadLitUpstreamSuitePin().implementation.find((p) => p.name === "lit-html");
assert.ok(pin, "Missing lit-html package pin");
const { entryModulePath } = setupPinnedPackage({
  here: fileURLToPath(new URL("../tests/dogfood/", import.meta.url)),
  name: pin.name,
  pin,
  extractionDirectory: ".npm-compat/lit-html",
});
const scoped = process.argv.includes("--element");

function mount(dom) {
  const { document } = dom.window;
  if (!scoped) return document.body;
  document.body.innerHTML = "<aside>outside</aside><section></section>";
  return document.querySelector("section");
}

const driver = `import { html, render } from "./lit-html.js";
const root = document.body;
export function run(count: number, seed: number): number {
  let total = 0;
  for (let i = 0; i < count; i++) {
    const n = (seed + i) & 255;
    render(html\`<p data-row=\${n}>item \${n}</p>\`, root);
    total += n;
  }
  return total;
}`;
const program = {
  entry: "driver.ts",
  files: { "driver.ts": driver, "lit-html.js": readFileSync(entryModulePath, "utf8") },
};
const now = () => performance.now();

async function wasm(target) {
  const build = await compilePreparedBenchmark(program, { target, usesPage: true, optimizeLevel: 4 });
  assert.ok(build.ok, build.error);
  assert.ok(build.optimized, build.optimizeWarning);
  const dom = createTestPage();
  const root = mount(dom);
  const start = now();
  const module = new WebAssembly.Module(build.binary);
  // The compiler already validated imports with WebAssembly.Module.
  const ready = now();
  const { exports } = startOnPage(module, scoped ? root : dom.window.document);
  exports.__module_init?.();
  const initMs = now() - ready;
  const { compileMs, optimizeMs } = build;
  return {
    target,
    run: exports.run,
    dom,
    root,
    setup: { compileMs, optimizeMs, bytes: build.binary.length, repeatModuleMs: ready - start, initMs },
  };
}

async function native(dom) {
  const root = mount(dom);
  const source = stripTypes(
    scoped ? driver.replace("document.body", 'document.querySelector("section")') : driver,
  ).replace('"./lit-html.js"', JSON.stringify(pathToFileURL(entryModulePath).href));
  const start = now();
  const { run } = await import("data:text/javascript," + encodeURIComponent(source));
  return { target: "v8", run, dom, root, setup: { importMs: now() - start } };
}

function check(lane, node, last) {
  const { document } = lane.dom.window;
  if (scoped) {
    assert.equal(document.body.firstElementChild.outerHTML, "<aside>outside</aside>");
    assert.equal(document.body.lastElementChild, lane.root);
  }
  assert.equal(lane.root.childElementCount, 1);
  assert.equal(lane.root.firstElementChild, node);
  assert.equal(node.outerHTML.replace(/<!--.*?-->/g, ""), `<p data-row="${last}">item ${last}</p>`);
}

function verify(lane) {
  const {
    run,
    dom: { window },
  } = lane;
  const start = now();
  const result = run(1, 17);
  lane.setup.firstRenderMs = now() - start;
  assert.equal(result, 17);
  const node = lane.root.firstElementChild;
  check(lane, node, 17);
  const observer = new window.MutationObserver(() => {});
  observer.observe(node, { subtree: true, childList: true, attributeOldValue: true, characterDataOldValue: true });
  assert.equal(run(256, 254), 32640);
  const records = observer.takeRecords();
  observer.disconnect();
  const previous = Array.from({ length: 256 }, (_, i) => String(i === 0 ? 17 : (253 + i) & 255));
  assert.equal(records.length, 512);
  for (const kind of ["attributes", "characterData"]) {
    assert.deepEqual(
      records.filter((r) => r.type === kind).map((r) => r.oldValue),
      previous,
    );
  }
  check(lane, node, 253);
  return node;
}

const median = (values) => {
  const a = [...values].sort((a, b) => a - b);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};

function measure(lanes) {
  const rows = lanes.map((lane) => ({ ...lane, node: verify(lane), emptyUs: [], samples: [] }));
  const count = 256;
  // A full cycle changes both fields on every iteration and has a constant sum.
  for (let i = 0; i < 90; i++) {
    const seed = 17 * i + 42;
    const order = rows.slice(i % rows.length).concat(rows.slice(0, i % rows.length));
    if (i % 2) order.reverse();
    for (const lane of order) {
      const start = now();
      const empty = lane.run(0, seed);
      const ready = now();
      const sum = lane.run(count, seed);
      const end = now();
      assert.equal(empty, 0);
      assert.equal(sum, 32640);
      check(lane, lane.node, (seed + count - 1) & 255);
      if (i >= 30) {
        lane.emptyUs.push((ready - start) * 1000);
        lane.samples.push(((end - ready) * 1000) / count);
      }
    }
  }
  return rows.map(({ target, setup, emptyUs, samples }) => ({
    target,
    ...setup,
    emptyBatchUs: median(emptyUs),
    warmUpdateUs: median(samples),
    pairedSpeedVsV8: median(samples.map((v, i) => rows[0].samples[i] / v)),
    samples,
  }));
}

const env = installReactTestEnvironment();
const lanes = [];
try {
  lanes.push(await native(env.dom));
  for (const target of ["standalone", "linear"]) lanes.push(await wasm(target));
  console.log(
    JSON.stringify(
      { root: scoped ? "element" : "document", version: pin.version, node: process.version, results: measure(lanes) },
      null,
      2,
    ),
  );
} finally {
  for (const lane of lanes.slice(1)) lane.dom.window.close();
  env.cleanup();
}
