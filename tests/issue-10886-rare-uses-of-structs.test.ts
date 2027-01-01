// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10886: a class keeps its fixed fields where code rarely does something else with its instances. */
import { format } from "node:util";
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { check, checkModules, checkScript, structsIn } from "./helpers/sealed-programs.js";

const SUM = `sum() { return this.x + this.y + this.x + this.y + this.x + this.y; }`;
const CLASSES = `
class P { constructor(x, y) { this.x = x; this.y = y; } ${SUM} }
class Q { constructor(x, y) { this.x = x; this.y = y; this.z = 1; } ${SUM} }
const p = new P(1, 2), q = new Q(3, 4), out = [p.sum(), q.sum()];`;
const program = (use: string, classes = CLASSES): string =>
  `"use strict"; ${classes} function test() { ${use} return out.join() + "|" + p.sum() + "|" + q.sum(); }`;
const failing = (code: string): string =>
  `try { ${code} } catch (e) { out.push(e.name + ": " + e.message.slice(0, 48)); }`;

const READ_ONLY = `
class P { constructor(x, y) { this.x = x; Object.defineProperty(this, "y", { enumerable: true, value: y }); this.z = 0; } ${SUM} }
class Q { constructor(x, y) { this.x = x; this.y = y; this.z = 1; } ${SUM} }
const p = new P(1, 2), q = new Q(3, 4), out = [p.sum(), q.sum()];
function put(o, name, v) { o[name] = v; }`;

/** An access under "x", "extra" or undefined. */
const NAMES = `const names = ["x", "extra", undefined]; function put(o, i, v) { o[names[i]] = v; } function get(o, i) { return o[names[i]]; }`;

describe("#10886 a store in a field that is read-only", () => {
  const both = `put(q, "y", 9); ${failing(`put(p, "y", 9);`)} put(p, "x", 5); put(q, "x", 6);`;

  it("throws in strict code", () => check(program(both, READ_ONLY), ["P", "Q"]));

  it("does nothing in sloppy code", () =>
    checkScript(program(both, READ_ONLY).slice('"use strict";'.length), ["P", "Q"]));

  it("throws under a name that is spelled", () =>
    check(program(`${failing(`(out.length ? p : q).y = 9;`)} (out.length > 99 ? p : q).y = 8;`, READ_ONLY), [
      "P",
      "Q",
    ]));

  it("evaluates the value first", () =>
    check(program(`${failing(`put(p, "y", out.push("value"));`)} ${failing(`p.y += out.push("sum");`)}`, READ_ONLY), [
      "P",
      "Q",
    ]));
});

describe("#10886 a store of an element", () => {
  const PUT = `function put(o, i, v) { o[i] = v; } function at(o, i) { return o[i]; }`;

  it("can mean instances of several classes", () =>
    check(
      program(`${PUT} put(p, 1, "one"); put(q, 2, "two"); out.push(at(p, 1), at(p, 2), at(q, 1), at(q, 2), at(p, 1));`),
      ["P", "Q"],
    ));
});

describe("#10886 a store in number memory", () => {
  const source = `
    class P { constructor(x, y) { this.x = x; this.y = y; } ${SUM} valueOf() { return this.x; } }
    class Q { constructor(x, y) { this.x = x; this.y = y; } ${SUM} }
    const p = new P(1.5, 2), q = new Q(3, 4);
    function put(o, i, v) { o[i] = v; }
    export function test() {
      const floats = new Float32Array(3), bytes = new Uint8Array(2), out = [p.sum(), q.sum()];
      put(floats, 0, p); put(floats, 1, q); put(floats, 2, "4"); put(bytes, 0, p); bytes[1] = p;
      return [...out, floats.join(), bytes.join()].join("|");
    }`;

  it.each(["standalone", "linear"] as const)("converts an instance as an operator does (%s)", (target) =>
    checkModules({ "main.mjs": source }, ["P", "Q"], target),
  );
});

describe("#10886 a name that only a key in brackets can mean", () => {
  const printing = `if (out.length > 99) console.log(p, q);`;

  it.each([
    [
      "is read where it was stored",
      `put(p, 1, "e"); put(q, 2, "u"); out.push(get(p, 1), get(p, 2), get(q, 1), get(q, 2));`,
    ],
    ["is read where it is spelled", `put(p, 1, "e"); put(q, 1, 1); out.push(p.extra, q.extra, p.undefined);`],
    [
      "is found on the prototype first",
      `P.prototype.extra = "above"; put(q, 1, 1); out.push(p.extra); put(p, 1, "own"); out.push(p.extra, get(p, 1), new P(1, 1).extra);`,
    ],
    [
      "can be stored again",
      `for (let i = 0; i < 6; i++) put(i % 2 ? p : q, i % 3, i); out.push(get(p, 0), get(p, 1), get(p, 2), get(q, 0), get(q, 1), get(q, 2));`,
    ],
    [
      "has a compound assignment",
      `function add(o, i) { o[names[i]] += 1; return o[names[i]]++; } put(p, 1, 1); out.push(add(p, 1), add(q, 1), get(p, 1), add(p, 0));`,
    ],
    [
      "leaves `instanceof` alone",
      `put(p, 1, 1); out.push(p instanceof P, p instanceof Q, q instanceof Q, p.constructor === P);`,
    ],
  ])("%s", (_name, use) => check(program(`${NAMES} ${use} ${printing}`), ["P", "Q"]));
});

describe("#10886 the conversion to a primitive", () => {
  const converting = (member: string): string => `
    class P { constructor(x, y) { this.x = x; this.y = y; } ${SUM} ${member} }
    const p = new P(1, 2), q = new P(3, 4), out = [p.sum(), q.sum()];`;

  it("does not ask a method under another symbol", () =>
    check(program(`out.push(p * 2, +q, p < 1, ${"`${q}`"});`, converting(`*[Symbol.iterator]() { yield this.x; }`)), [
      "P",
    ]));

  it.each([
    ["Symbol.toPrimitive", `[Symbol.toPrimitive](hint) { return hint === "number" ? this.x : hint; }`],
    ["Symbol.toStringTag", `get [Symbol.toStringTag]() { return "T" + this.x; }`],
  ])("asks %s", (_name, member) =>
    check(program(`out.push(p * 2, p + "", ${"`${q}`"});`, converting(member)), expect.anything()),
  );

  it("asks a text under Symbol.toStringTag", () =>
    check(
      program(`P.prototype[Symbol.toStringTag] = "T"; out.push(p + "", ${"`${q}`"});`, converting("")),
      expect.anything(),
    ));
});

const PRINTED: readonly (readonly [name: string, source: string])[] = [
  [
    "elements",
    `function put(o, i, v) { o[i] = v; } console.log(p, q); put(p, 3, "c"); put(p, 1, p); put([], 1, 1); console.log(p, q, [p]);`,
  ],
  [
    "names that come later",
    `${NAMES} put(p, 1, 1); put(p, 2, 2); put(q, 2, 2); put(q, 1, 1); put(q, 0, 0); console.log(p, q); console.log("%j", q);`,
  ],
  [
    "names between which a field comes",
    `${NAMES} const later = (o) => { o.late = true; }; const r = new P(5, 6), s = new P(7, 8);
     put(p, 1, 1); later(p); put(p, 2, 2); later(r); put(r, 2, 2); put(r, 1, 1); later(r); put(s, 2, 2); put(s, 1, 1); later(s); later(q); console.log(p, q, r, s, new P(9, 9));`,
  ],
  [
    "fractions",
    `${NAMES} const index = (o, i, v) => { o[i] = v; }; const later = (o) => { o.late = true; };
     index(p, 0.5, 1); later(p); index(p, -1, 2); index(p, 0, 3); later(q); index(q, 1.5, 4); index([], 0, 0); console.log(p, q);`,
  ],
  [
    "what the prototype has",
    `${NAMES} P.prototype.extra = 1; console.log(p); put(p, 1, 1); put(q, 2, 1); console.log(p, q);`,
  ],
];

const nodePrints = (source: string): string => {
  const lines: string[] = [];
  new Function("console", source)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  return lines.join("");
};

describe("#10886 the console", { timeout: 240_000 }, () => {
  it.each(PRINTED)("shows %s", async (_name, use) => {
    await yieldToRpc();
    const source = `"use strict"; ${CLASSES} ${use} console.log(out.length, p.sum(), q.sum());`;
    const { result, names } = await structsIn(() =>
      compilePreparedBenchmark({ files: { "main.mjs": source }, entry: "main.mjs" }, { target: "standalone" }),
    );
    if (!result.ok) throw new Error(result.error);
    expect(printedBy(result.binary)).toBe(nodePrints(source));
    expect(names).toEqual(["P", "Q"]);
  });
});
