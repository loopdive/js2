// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { UNSUPPORTED_PREFIX } from "../src/ir/control-flow/unsupported-throws.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { buildNumberProgram } from "./helpers/number-programs.js";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const read = `
function read(keys, receiver) {
  let text = "";
  for (const k in keys) text += "|" + receiver[k];
  return text;
}`;
const cases = {
  "own values including null and undefined": `
    const o = {a: null, b: undefined, c: false, d: 0};
    return read(o, o);`,
  "a getter deletes a later property and replaces the prototype": `
    const proto = {b: 9}, o = Object.create(proto);
    let count = 0;
    Object.defineProperty(o, "a", {get() { delete this.b; Object.setPrototypeOf(this, {b: 19}); return ++count; }});
    o.b = 2;
    return read({a:1, b:1}, o) + ":" + count;`,
  "proxy trap and receiver": `
    const seen = [];
    const p = new Proxy({a: 1}, { get(t,k,r) { seen.push(k, r === p); return t[k]; } });
    return read({a:1, b:1}, p) + ":" + seen.join();`,
  "string primitives and wrappers": `
    const keys = {0:1, length:1};
    return read(keys, "abc") + read(keys, new String("defg"));`,
  "a nullish receiver still throws": `
    try { return read({x:1}, null); } catch (e) { return e.name; }`,
};
const source = textProgram(read, Object.values(cases));
const expected = expectedTexts(source, Object.keys(cases).length);

describe.each(["linear", "wasmgc"] as const)("known string keys (%s)", (backend) => {
  it("keeps the original source location when a computed read misses", async () => {
    const code = `function subject() {}
function read(keys, receiver) {
  for (const k in keys) return receiver[k];
}
console.log(read({x:1}, {x:42}));
try { console.log(read({arguments:1}, subject)); }
catch (e) { console.log(e.message); }`;
    const lines = await printedWithoutAborts(code, {
      ...runnerOptions(),
      ...laneOptions(backend),
      unsupportedCode: "throw",
    });
    expect(lines).toEqual(["42", `${UNSUPPORTED_PREFIX}a function's own arguments object (test.js:2:1)`]);
  }, 120_000);

  it.each([false, true])(
    "tests own data before receiver dispatch unless forced to miss (%s)",
    async (forced) => {
      const { value, run, wat } = await buildNumberProgram(source, backend, false, {
        emitWat: true,
        ...(forced && { forcedMisses: { every: 1, first: 0 } }),
      });
      Object.keys(cases).forEach((name, i) => expect(i ? run() : value, name).toBe(expected[i]));
      const calls = watCallTargets(wat!, watFunction(wat!, "read"));
      const probes = calls.filter((name) => name.endsWith("js.object.try-read-own-data"));
      expect(probes).toHaveLength(1);
      const index = calls.findIndex((name) => name.endsWith("js.object.string-primitive-index"));
      expect(index).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(probes[0]!) < index).toBe(!forced);
    },
    120_000,
  );
});
