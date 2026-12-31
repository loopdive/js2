// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6635) `map.get(key)[name]` in one expression reads and writes the object that the map holds.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6635: a member of what a map answers", () => {
  scriptRowsAgreeWithNode([
    [
      "reads",
      `
const V = new WeakMap();
const r = {};
const seed = Object.create(null);
V.set(r, seed);
seed["slot-x"] = 42;
function probeChainedRead() {
    const v = V.get(r)["slot-x"];
    return v === 42 ? 1 : (v === undefined ? 2 : 3);
}
return probeChainedRead();`,
    ],
    [
      "writes",
      `
const V = new WeakMap();
const r = {};
V.set(r, Object.create(null));
function probeChainedWriteRead() {
    V.get(r)["slot-x"] = 42;
    const v = V.get(r)["slot-x"];
    return v === 42 ? 1 : (v === undefined ? 2 : 3);
}
return probeChainedWriteRead();`,
    ],
    [
      "reads through `?.`",
      `
const V = new WeakMap();
function Q(o) { return V.get(o); }
function re(o, t) {
    const n = Q(o)?.[t];
    if (n === undefined)
        throw new TypeError("Missing internal slot " + t);
    return n;
}
const r = {};
V.set(r, Object.create(null));
function oe(o, t, n) {
    const rr = Q(o);
    rr[t] = n;
}
oe(r, "slot-x", 42);
function probeOptionalChained() {
    const v = re(r, "slot-x");
    return v === 42 ? 1 : (v === undefined ? 2 : (v === null ? 3 : 4));
}
return probeOptionalChained();`,
    ],
    [
      "the result of another function",
      `
const n = Object.create(null);
function getDict() { return n; }
function probe() {
    getDict()["slot-x"] = 42;
    const v = getDict()["slot-x"];
    return v === 42 ? 1 : (v === undefined ? 2 : 3);
}
return probe();`,
    ],
    [
      "the object in a variable first",
      `
const V = new Map();
const r = {};
V.set(r, Object.create(null));
function probe() {
    const d = V.get(r);
    d["slot-x"] = 42;
    const v = d["slot-x"];
    return v === 42 ? 1 : (v === undefined ? 2 : 3);
}
return probe();`,
    ],
    [
      "a number in the map",
      `
const V = new Map();
const r = {};
V.set(r, 42);
function probe() {
    const v = V.get(r);
    return v === 42 ? 1 : (v === undefined ? 2 : 3);
}
return probe();`,
    ],
  ]);
});
