// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { withForcedMisses } from "../src/shared/contracts/forced-misses.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram, expected } from "./helpers/prepared-program-answers.js";
import type { Backend } from "./helpers/number-programs.js";
import { sharedReadProbeUses } from "./helpers/shared-read-probes.js";

function loop(setup: string, body: string) {
  return `let calls=0;
  const fixed=Object.freeze({x:1,y:3}), other=Object.freeze({x:2,y:4});
  ${setup}
  export function run(){
    let n=0;
    for(let i=0;i<6;i++) {
      let item=rows[i%2];
      ${body}
    }
    return n+calls*100;
  }`;
}
const read = "n+=item.x; n+=item.x; n+=item.x;";
const fixed = loop("const rows=[fixed,other];", read);
const two = loop(
  "const rows=[fixed,other];",
  "n+=item.x; n+=item.y; n+=item['x']; n+=item['y']; n+=item.x; n+=item.y;",
);
const mixed = loop("const rows=[fixed,Object.freeze({get x(){calls++;return calls}})];", read);
const proxy = loop("const rows=[new Proxy(other,{get(t,k){calls++;return t[k]}}),fixed];", read);
const inherited = loop("const proto={get x(){calls++;return calls}};const rows=[Object.create(proto),other];", read);
const configurable = loop(
  "const rows=[Object.defineProperty({},'x',{value:2,configurable:true}),{x:4}];",
  'n+=item.x; Object.defineProperty(item,"x",{value:5}); n+=item.x; n+=item.x;',
);
const mutable = loop(
  "const rows=[Object.seal({x:1}),Object.seal({x:2})];",
  "n+=item.x; item.x++; n+=item.x; n+=item.x;",
);
const changed = loop("const rows=[fixed,other];", "n+=item.x; item=other; n+=item.x; n+=item.x;");
const nested = loop(
  `
  const rows=[Object.defineProperty({},"child",{value:{x:1}}),Object.freeze({child:{x:2}})];
`,
  "n+=item.child.x; item.child.x++; n+=item.child.x;",
);
const ordinary = loop(
  "function f(){calls++;return this.y} const rows=[Object.freeze({f,y:1}),Object.freeze({f,y:2})];",
  "n+=item.f(); n+=item.f(); n+=item.f();",
);
const method = loop(
  `
  function get(){calls++;return this.y}
  const rows=[Object.freeze({charCodeAt:get,y:2}),"abc"];
`,
  "n+=item.charCodeAt(0); n+=item.charCodeAt(0); n+=item.charCodeAt(0);",
);

describe.each<Backend>(["wasmgc", "linear"])("#11044 repeated field reads on %s", (backend) => {
  const guards = (source: string, maxChecks = 1) =>
    sharedReadProbeUses(finalIr("fields.js", source, backend).ir, "run", "js.object.try-read-fixed-data", maxChecks);
  it("can disable just one of two independent probes", () => {
    expect(guards(two, 2)).toEqual([3, 3]);
    expect(withForcedMisses({ every: 2, first: 0 }, () => guards(two))).toEqual([3]);
  }, 90000);
  it("uses one permanent data check for three reads on the same receiver", () => {
    expect(guards(fixed)).toContain(3);
    expect(withForcedMisses({ every: 1, first: 0 }, () => guards(fixed))).toEqual([]);
    expect(guards(changed)).toEqual([]);
    expect(guards(method)).toEqual([]);
  }, 90000);
  it.each(
    Object.entries({ fixed, two, mixed, proxy, inherited, configurable, mutable, changed, nested, ordinary, method }),
  )(
    "%s",
    async (_, source) => {
      const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
      const target = backend === "wasmgc" ? "standalone" : "linear";
      expect((await runProgram(program, ["run"], { target })).values).toEqual([expected(source)]);
    },
    90000,
  );
});
