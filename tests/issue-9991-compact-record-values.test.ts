// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9991) `Object.values` reads the fields of a compact record without building its property table. */
import { describe, expect, it } from "vitest";
import { textBodies } from "./helpers/value-list-programs.js";

/**
 * Each constructor has three fields or more, so its objects start as compact records. A program with a Proxy has none.
 */
const CONSTRUCTORS = `function Item(a) { this.type = "Item"; this.start = a; this.end = 3; }
function Seven() { this.a = 1; this.b = 2; this.c = 3; this.d = 4; this.e = 5; this.f = 6; this.g = 7; }
function Index(a) { this.b = a; this["2"] = "two"; this["0"] = "zero"; this["01"] = "text"; this.a = 1; }`;

const BODIES: Record<string, string> = {
  "a few fields": `return list(new Item(-0)) + list(new Item(undefined)) + list(new Item(null)) + list(new Item(7e10));`,
  "as many as fit inline, and more": `const o = new Seven(); let s = list(o); o.h = 8; s += list(o); o.i = 9; s += list(o); o.j = 10; return s + list(o);`,
  "nine fields, the values after a write": `const o = new Seven(); o.h = 8; o.i = 9; o.g = "g"; o.i = "i"; o.a = null; return list(o);`,
  "indices come first": `return list(new Index(5)) + Object.keys(new Index(5)).join();`,
  "an index added later": `const o = new Item(1); const s = list(o); o["3"] = "three"; o.z = 1; return s + list(o);`,
  "computed names": `const o = new Item(1); for (const k of ["x", "1", "y"]) o[k] = k; return list(o);`,
  "listed, changed and listed again": `const o = new Item(1); const v = Object.values(o); o.start = 2; o.more = 3; v.push("own"); return v.join() + list(o) + o.start + o.more;`,
  "the list keeps the object as it was": `const o = new Item(1); const v = Object.values(o); v[0] = "changed"; v.length = 1; return o.type + list(o) + v.join();`,
  "deleted and made again": `const o = new Item(1); let s = list(o); delete o.type; s += list(o); o.type = "again"; return s + list(o);`,
  "not enumerable": `const o = new Item(1); let s = list(o); Object.defineProperty(o, "type", { enumerable: false }); return s + list(o);`,
  "a getter": `const o = new Item(1); let s = list(o); Object.defineProperty(o, "g", { enumerable: true, get() { delete this.start; return 5; } }); return s + list(o) + list(o);`,
  "a Symbol": `const o = new Item(1); o[Symbol("s")] = 2; o.last = 3; return list(o);`,
  frozen: `const o = Object.freeze(new Item(1)); return list(o) + Object.isFrozen(o);`,
  "another prototype": `const o = new Item(1); Object.setPrototypeOf(o, { inherited: 1 }); return list(o) + o.inherited;`,
  "reads and other lists after it": `const o = new Item(1); let s = list(o); for (const k in o) s += k; return s + Object.keys(o).join() + Object.entries(o).join() + JSON.stringify(o) + ("start" in o) + o.start;`,
  "an object of a literal": `const o = { a: 1, b: [2], c: "x" }; const s = list(o); o.d = 4; return s + list(o);`,
  "a tree": `const t = new Item([new Item(1), new Item([new Item(2)])]); const walk = (n) => { let k = 1; for (const v of Object.values(n)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === "string") k += walk(c); return k; }; return walk(t) + "" + walk(t);`,
};

/** Programs with a prototype of 128 methods or more give their records other places for the values of a site. */
const PRELUDES = {
  "small prototypes": CONSTRUCTORS,
  "a large prototype": `${CONSTRUCTORS}
function Large() { this.a = 1; this.b = 2; }
${Array.from({ length: 140 }, (_, i) => `Large.prototype.m${i} = function () { return this.a + ${i}; };`).join("\n")}
new Large().m7();`,
};

describe.each(Object.entries(PRELUDES))("#9991 the values of a compact record (%s)", (_, prelude) => {
  const { names, expected, answers } = textBodies(BODIES, prelude);
  const compiled = answers("wasmgc");

  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await compiled)[index]).toBe(expected[index]);
  });
});
