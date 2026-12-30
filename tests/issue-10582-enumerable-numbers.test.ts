// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10582) Integer sums can ignore key order only after proving the whole loop. */
import { describe, expect, it } from "vitest";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";
import { watCallTargets, watFunction, watInstructionCount } from "./helpers/wat-functions.js";

const probe = "js.object.try-sum-integers";
const total = `function total(o) {
  const keys = Object.keys(o);
  let s = 0;
  for (let i=0; i<keys.length; i++) s += o[keys[i]];
  return s;
}`;

const changing = `
  const a = {x: 1, y: -7}, b = {x: 2, z: 5, y: -7};
  let s = 0;
  for (let i=0; i<30; i++) { a.y = i; s += total((i&1) ? a : b); }
  delete b.z;
  return s + total(Object.freeze(b)) + total({}) + total({0:1073741823, 10:-1073741824, 1:1073741823});`;

describe.each(BACKENDS)("Object.keys numeric reductions on %s", (backend) => {
  it("uses the probe for a private list and preserves the original loop on forced misses", async () => {
    const source = numberProgramSource([total, changing]);
    const expected = expectedNumber(source);
    const fast = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(fast.value).toBe(expected);
    expect(watInstructionCount(watFunction(fast.wat!, "native-realm:source-objects:" + probe))).toBeGreaterThan(5);
    const slow = await buildNumberProgram(source, backend, false, {
      forcedMisses: { every: 1, first: 0 },
      emitWat: true,
    });
    expect(slow.wat).not.toContain(probe);
    expect(slow.value).toBe(expected);
  });

  for (const [name, body] of Object.entries({
    "order-sensitive numbers": "return total({x: 1, 2: -1e20, 1: 1e20});",
    "string concatenation": "return total({x: 3, y: '4', z: 2});",
    "a getter makes the table eligible during the fallback": `
      const o = {get x(){delete this.x; return 2;}, y:3};
      return total(o);`,
    "coercion mutates the next value": `
      let calls = 0;
      const o = {a: {valueOf(){ calls++; o.b=9; return 2; }}, b: 3};
      return total(o) + 10*calls;`,
    "accessor deletes a later key with a prototype replacement": `
      let calls = 0;
      const o = {a:1, get b(){ calls++; delete this.c; return 3; }, c:4};
      Object.setPrototypeOf(o, {c:7});
      return total(o) + 10*calls;`,
  })) {
    it(name, async () => {
      const source = numberProgramSource([total, "if(total({x:1,y:2}) !== 3) return -1; " + body]);
      const result = await buildNumberProgram(source, backend, false, { emitWat: true });
      expect(watCallTargets(result.wat!, result.wat!).filter((name) => name.endsWith(probe))).toHaveLength(1);
      expect(result.value).toBe(expectedNumber(source));
    });
  }

  for (const [name, body] of Object.entries({
    "order-sensitive numbers and symbols": `
      const a = { x: 1, 2: -1e20, 1: 1e20, [Symbol()]: 100 };
      return 100 * total(a) + total({a: 1.25, b: -0.5}) + total({x: -0});`,
    "proxy observes the snapshot and each value once": `
      let calls = 0;
      const p = new Proxy({a:1,b:2}, {
        ownKeys(){ calls+=10; return ['b','a']; },
        get(t,k){ calls++; return t[k]; }
      });
      return total(p) + 10*calls;`,
    "hidden fields, inherited fields and arrays": `
      const o = {a: 5};
      Object.defineProperty(o, 'b', {value: 9});
      Object.prototype.extra = 2;
      const result = total(o) + total([3,4]);
      delete Object.prototype.extra;
      return result;`,
  })) {
    it(name, async () => {
      const source = numberProgramSource([total, "if(total({x:1,y:2}) !== 3) return -1; " + body]);
      const result = await buildNumberProgram(source, backend, false, { emitWat: true });
      expect(result.wat).not.toContain(probe);
      expect(result.value).toBe(expectedNumber(source));
    });
  }

  it("declines observable writes, a distinct receiver, changed bounds and a replaced builtin", async () => {
    const source = numberProgramSource([
      [
        total.replace("total(o)", "other(o,p)").replace("o[keys", "p[keys"),
        total.replace("total(o)", "write(o)").replace("s += o[keys[i]];", "{s += o[keys[i]]; o.b = 8;}"),
        total.replace("total(o)", "bound(o)").replace("keys.length", "keys.length - 1"),
        total.replace("total(o)", "stride(o)").replace("i++", "i+=2"),
        total.replace("total(o)", "initial(o)").replace("s = 0", "s = 1"),
      ].join("\n"),
      "const o={a:1,b:3}; return other(o,{a:2,b:5}) + write(o) + bound(o) + stride(o) + initial(o);",
    ]);
    const result = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(source));
    expect(result.wat).not.toContain(probe);
    const replaced = numberProgramSource([total, "Object.keys = () => ['b']; return total({a:2,b:5});"]);
    expect((await buildNumberProgram(replaced, backend)).value).toBe(expectedNumber(replaced));
  });
});
