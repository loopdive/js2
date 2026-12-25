// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9240) A define on a module namespace answers as §10.4.6.6 says, and a module may export indices, against Node.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode, modulesRefusal } from "./helpers/prepared-module-agreement.js";

const ATTEMPT = `const attempt = (f) => { try { return String(f()); } catch (error) { return error.name; } };\n`;

describe("#9240 module namespace objects", () => {
  it("answers whether a define changes nothing", () =>
    modulesAgreeWithNode({
      "entry.mjs": `import * as ns from "./m.mjs";
${ATTEMPT}
const same = { value: 1, writable: true, enumerable: true, configurable: false };
const plain = Object.defineProperty({}, "a", { value: 1, writable: true });
var out = "";
for (const change of [{}, same, { value: 2 }, { writable: false }, { enumerable: false }, { configurable: true }, { get() {} }])
  out += [
    attempt(() => Reflect.defineProperty(ns, "a", change)),
    attempt(() => Object.defineProperty(ns, "a", change) === ns),
    attempt(() => Reflect.defineProperty(ns, "b", change)),
  ].join() + ";";
const trapped = new Proxy(ns, { defineProperty: () => true });
out += [Reflect.defineProperty(trapped, "a", { value: 2 }), Reflect.defineProperty(ns, Symbol.toStringTag, { value: "x" })];
out += [Reflect.defineProperty(plain, "a", { value: 2 }), plain.a, ns.a].join();`,
      "m.mjs": `export let a = 1; export const own = 2;`,
    }));

  it("holds the exports of a module that exports indices", () =>
    modulesAgreeWithNode({
      "entry.mjs": `import * as ns from "./m.mjs";
${ATTEMPT}
var out = [
  ns[0], ns[1], ns[2], Object.keys(ns), 0 in ns, 2 in ns,
  attempt(() => { ns[0] = 1; }), attempt(() => { delete ns[0]; }), Reflect.set(ns, 1, 1), delete ns[2],
].join();`,
      "m.mjs": `const a = "a", b = "b", c = "c"; export { a as "0", b as "1", c };`,
    }));

  it("refuses one whose exports an ordinary object lists in another order", async () => {
    const files = {
      "entry.mjs": `import * as ns from "./m.mjs"; var out = Object.keys(ns).join();`,
      "m.mjs": `const a = 1, b = 2; export { a as "2", b as "10" };`,
    };
    expect(await modulesRefusal(files)).toContain("exports an index after another name");
  });
});
