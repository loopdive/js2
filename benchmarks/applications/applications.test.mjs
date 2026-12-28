import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inputs, load, verify } from "./measure.mjs";
import { report, targets, validate } from "./report.mjs";
import { setup } from "./setup.mjs";

test("the API input order is seeded and visits every request exactly once", () => {
  const order = inputs("api-in-memory", 42);
  assert.deepEqual(order, inputs("api-in-memory", 42));
  assert.notDeepEqual(order, inputs("api-in-memory", 43));
  assert.deepEqual(
    order.toSorted((a, b) => a - b),
    Array.from({ length: 10000 }, (_, i) => i),
  );
});

test("verify the whole output even if the hash and length agree", () => {
  const api = { run: () => 42, size: () => 1, at: () => 65 };
  const reference = verify(api, [7]);
  const wrong = verify({ ...api, at: () => 66 }, [7], reference);
  assert.deepEqual(wrong, { status: "divergent", passed: 0, input: 7 });
});

test("a missing lane, a mismatched digest and a timing on failure all invalidate a report", () => {
  const names = ["json"];
  const rows = targets.map((target) => ({
    target,
    name: "json",
    status: "verified",
    passed: 1000,
    digest: "a".repeat(64),
    compileMs: 10,
    bytes: 5000,
  }));
  const data = report(names, {}, 42, true, rows);
  validate(data, names);
  assert.throws(() => validate({ ...data, rows: rows.slice(1) }, names));
  rows[2].digest = "b".repeat(64);
  assert.throws(() => validate(data, names));
  rows[2].status = "failed";
  validate(data, names);
  rows[2].runs = [];
  assert.throws(() => validate(data, names));
});

test("a timed report requires every round from five processes", () => {
  const run = { setupMs: 1, idleBytes: 1, firstUs: 1, peakBytes: 1, repeats: 1, samplesUs: Array(9).fill(5) };
  const rows = targets.map((target) => ({
    target,
    name: "json",
    status: "verified",
    passed: 1000,
    digest: "a".repeat(64),
    compileMs: 10,
    bytes: 5000,
    runs: Array(5).fill(run),
  }));
  const data = report(["json"], {}, 42, false, rows);
  validate(data, ["json"]);
  rows[1].runs.pop();
  assert.throws(() => validate(data, ["json"]));
});

test("pinned Hono returns the correct parameter and React escapes text and attributes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "js2-apps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await setup(dir, ["hono-routing", "react-ssr"]);
  const routing = await load(dir, "hono-routing", "node");
  assert.deepEqual(verify(routing, [0, 1, 2, 43, 64]).outputs, ["", "health", "", "43", "64"]);
  const react = await load(dir, "react-ssr", "node");
  const [short, long] = verify(react, [0, 5]).outputs;
  assert.match(short, /title="A &amp; &quot;B&quot;">Item &lt;0&gt;/);
  assert.equal(short.match(/<li /g).length, 3);
  assert.equal(long.match(/<li /g).length, 8);
});
