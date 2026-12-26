// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "distinguishes symbol identity on own and inherited properties without reading the value",
  () =>
    agrees(
      `var a = Symbol("same"), b = Symbol("same"), reads = 0;
var o = { get [a]() { reads++; return 1; } };
var child = Object.create(o);
var out = [Reflect.has(o,a),Reflect.has(o,b), a in child, b in child, reads].join("|");`,
    ),
  180000,
);

it(
  "converts a computed key once and preserves the prototype chain",
  () =>
    agrees(
      `var count=0, key = { toString: function() { count++; return "missing"; } };
function has(o,k) { return Reflect.has(o,k); }
var o = Object.create({present:1});
var out = [has(o,"present"),has(o,key),count,has(Object.create(null),"missing")].join("|");`,
    ),
  180000,
);

it(
  "keeps an inherited boxed string index",
  () =>
    agrees(
      `function has(t,k){return Reflect.has(t,k);}
var out = "" + has(Object.create(new String("ab")),"0");`,
    ),
  180000,
);

it(
  "(#8574) answers a miss under a constant key, and one whose chain crosses a built-in prototype",
  () =>
    agrees(
      `function id(x) { return x; }
var o = { 0: 1, length: 3 }, s = id(new String("ab"));
var out = [1 in o, "1" in o, 0 in o, "length" in o, "toString" in o, "push" in o, "push" in [], 5 in [1], 0 in s,
  2 in s, 1 in Object.create(s), "length" in {}, "name" in function () {}, "constructor" in Object.create(null),
  id("nothing") in [], id("nothing") in s, id("push") in [], Reflect.has({}, "7")].join("|");`,
    ),
  180000,
);

it(
  "(#8686) finds an error's stack accessor",
  () =>
    agrees(
      `function has(t,k){return Reflect.has(t,k);}
var out = ["stack" in new Error("m"), has(new Error(),"stack"), "stack" in {}, has({},"stack")].join("|");`,
    ),
  180000,
);

it(
  "(#8589) finds Array.prototype's @@unscopables",
  () => agrees('var out = "" + Reflect.has(Array.prototype, Symbol.unscopables);'),
  180000,
);

it(
  "(#9058) finds the __proto__ accessor of Object.prototype",
  () =>
    agrees(
      `function has(t,k){return Reflect.has(t,k);}
var out = [has({},"__proto__"), has(Object.create(null),"__proto__")].join();`,
    ),
  180000,
);

it(
  "refuses an inconclusive miss for an omitted string",
  () =>
    abortsAtRunTime(
      `function has(t,k){return Reflect.has(t,k);}
var error = new Error("x"); var out = "" + has(TypeError.bind(null),"prepareStackTrace");`,
      runnerOptions(),
      "property presence can depend on unpopulated realm properties",
      freshRealmOut,
    ),
  180000,
);
