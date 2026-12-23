// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const setup = `
function realm() { return this; }
var g = realm(), key = "Func" + "tion";
function make() { return Function("a", "return a + 1;"); }
var out = "" + make()(4);
`;

it.each([
  [
    "a live replacement",
    `
    g[key] = function(a,b) { "use strict"; return function() { return a + ":" + b; }; };
    out += "|" + make()();
  `,
  ],
  [
    "a getter returning the original",
    `
    var saved = g[key], calls = 0;
    Object.defineProperty(g, key, {get:function(){calls++;return saved;}});
    out += "|" + make()(5) + "|" + calls;
  `,
  ],
  [
    "a getter returning a strict replacement",
    `
    var calls = 0;
    Object.defineProperty(g, key, {get:function(){calls++;return function(){ "use strict"; return this === undefined; };}});
    out += "|" + make() + "|" + calls;
  `,
  ],
  [
    "a deleted binding",
    `
    delete g[key];
    try { make(); } catch(e) { out += "|" + (e instanceof ReferenceError); }
  `,
  ],
  [
    "a non-callable value",
    `
    g[key] = 17;
    try { make(); } catch(e) { out += "|" + (e instanceof TypeError); }
  `,
  ],
])(
  "resolves Function at every invocation with %s",
  async (_, body) => {
    await agreesWithNode(setup + body, true, runnerOptions(), freshRealmOut);
  },
  120000,
);

it("uses the original receiver and arguments through apply", async () => {
  await agreesWithNode(
    `
   function Box(){ Function("a,b","this.total=a+b;").apply(this,arguments); }
   var key="x"; function write(o,k){o[k]=3;} write({},key);
   var out = "" + new Box(3,4).total;
 `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 120000);
