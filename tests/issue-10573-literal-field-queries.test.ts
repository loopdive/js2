// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// A constructor enables whole-program object flow even for these short programs.
const owns =
  "function Row(){this.a=1} const item = new Row(); function owns(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }";
const inputs = `const row = {a: started, "": 0, "0": 1, undefined: false};
    const keys = ["a","missing","","0"]; `;

describe.each(BACKENDS)("local own-field questions on %s", (backend) => {
  for (const predicate of ["hasOwnProperty", "propertyIsEnumerable"]) {
    it("answers " + predicate + " without materializing the record", async () => {
      const source = numberProgramSource([
        owns.replace("hasOwnProperty", predicate),
        inputs +
          `
        let n=0;
        for(let i=0;i<19;++i) if(owns(row, keys[(started+i)&3])) n++;
        return n + (owns(row,"toString") ? 100 : 0);`,
      ]);
      const result = await buildNumberProgram(source, backend, false, { emitWat: true });
      expect(result.value).toBe(expectedNumber(source));
      const calls = watCallTargets(result.wat!, watFunction(result.wat!, "body"));
      expect(calls.filter((name) => name.startsWith("owns") || name.endsWith("js.object.create-default"))).toEqual([]);
    });
  }

  it("uses the high bits of unsigned keys read from a Number slot", async () => {
    const source = numberProgramSource([
      owns,
      inputs +
        `
        let seed=started, result=0;
        for(let i=0;i<40;++i) {
          seed=(seed*1664525+1013904223)>>>0;
          result=3*result+(owns(row,keys[seed>>>30])?1:0);
          result%=65521;
        }
        return result;`,
    ]);
    const result = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(result.value).toBe(expectedNumber(source));
    expect(watFunction(result.wat!, "body")).toContain("i32.trunc_sat_f64_u");
  });

  const cases = {
    "checks bit 31 and repeated keys": `
      const keys = [${Array(31).fill('"missing"').join(",")},"a"];
      const row = {a:false};
      let n=0;
      for(let i=0;i<32;++i) if(owns(row,keys[i])) n+=i;
      return n;`,
    "preserves a non-integral miss and the initializer": `
      const row = {a:++started, undefined:0};
      const keys = ["b","a"];
      return started*10 + (owns(row,keys[started/4])?1:0);`,
    "keeps writes to shared tables":
      inputs +
      `
      mutate(keys);
      return owns(row,keys[started]) ? 1 : 0;`,
    "keeps the undefined key outside the bounds":
      inputs +
      `
      let n=0;
      for(let i=-1;i<=5;++i) n=2*n+(owns(row,keys[i])?1:0);
      return n;`,
    "observes an alias write":
      inputs +
      `
      const other = keys;
      other[1] = "a";
      return owns(row,keys[started]) ? 1 : 0;`,
    "keeps ToPropertyKey and its effect on the record": `
      const o = {a:1};
      const key = { toString() { delete o.a; return "a"; } };
      return owns(o,key) ? 1 : 0;`,
    "keeps changes to the record and non-enumerable entries": `
      const o = {a:1};
      Object.defineProperty(o,"b",{value:2});
      return (owns(o,"b")?1:0) + (listed(o,"b")?2:0);`,
    "keeps the effects of the wrapper and field initializer": `
      const row = {a: ++started};
      const found = counted(row,"a");
      return 10*started + (found?1:0);`,
    "observes replacement of the method":
      inputs +
      `
      Object.prototype.hasOwnProperty = function(){return false};
      return owns(row, "a")?1:0;`,
    "keeps argument order and returned value": `
      const o = {a:1};
      return (reversed(o,"a")?1:0) + (inverted(o,"a")?2:0);`,
  };
  it.each(Object.entries(cases))("%s", async (_, body) => {
    const source = numberProgramSource([
      owns +
        `
      function mutate(keys){keys[1]="a"}
      function listed(o,k){return Object.prototype.propertyIsEnumerable.call(o,k)}
      function counted(o,k){started++; return Object.prototype.hasOwnProperty.call(o,k)}
      function reversed(o,k){return Object.prototype.hasOwnProperty.call(k,o)}
      function inverted(o,k){return !Object.prototype.hasOwnProperty.call(o,k)}`,
      body,
    ]);
    const result = await buildNumberProgram(source, backend);
    expect(result.value).toBe(expectedNumber(source));
  });
});
