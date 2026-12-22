// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8413: a top-level `let` or `const` holding a Map runs on the Prepared path and answers what node answers. */
import { expect, it } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("a const Map, filled at the top level and read in a function", async () => {
  await agreesWithNode(
    `
const m = new Map([[1, "a"], ["k", 2]]);
m.set(3, { v: 4 });
function read(key) { return m.get(key); }
var out = m.size + read(1) + read("k") + read(3).v + m.has(9) + (m instanceof Map);`,
    true,
    runnerOptions(),
  );
}, 180_000);

it("a let Map, reassigned to another Map and to a value of another type", async () => {
  await agreesWithNode(
    `
let m = new Map([[1, 1]]);
var out = m.size + "|";
m = new Map([[1, 1], [2, 2]]);
out += m.size + "|";
m = "text";
out += m;`,
    true,
    runnerOptions(),
  );
}, 180_000);

it("a read before the initializer throws", async () => {
  const source = `
var caught = "";
try { read(); } catch (e) { caught = e.name; }
const m = new Map();
function read() { return m.size; }`;
  expect(
    await runPrepared(`${source}\nif (caught !== "ReferenceError" || read() !== 0) throw 1;`, runnerOptions()),
  ).toBe("returned");
}, 180_000);
