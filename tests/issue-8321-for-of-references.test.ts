// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "rejects nullish and ordinary non-iterables before evaluating the assignment target",
  () =>
    agreesWithNode(
      `
var out = "", target = {}, x = "initial";
function key(){out+="key";return "x";}
try { for (target[key()] of null) out+="bad"; } catch(e) {out+=e instanceof TypeError;}
try { for (x of undefined) out+="bad"; } catch(e) {out+=e instanceof TypeError;}
try { for (var y of {}) out+="bad"; } catch(e) {out+=e instanceof TypeError;}
try { for (const z of {length: 1, 0: 2}) out+="bad"; } catch(e) {out+=e instanceof TypeError;}
out+="|"+x+"|"+typeof y;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "uses the live iterator method once with the literal as receiver",
  () =>
    agreesWithNode(
      `
var out = "";
var x;
for (x of {name:"receiver", [Symbol.iterator]:function(){
 out+=this.name;
 var i=0;
 return {next:function(){return {done:i===2, value:++i};}};
}}) out+="|"+x;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes a throwing iterator getter before entering the loop",
  () =>
    agreesWithNode(
      `
var out = "";
try { for(let k of {name:"once",get [Symbol.iterator](){out+=this.name;throw "stop";}}) out+="bad"; } catch(e) {out+="|"+e;}

`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
