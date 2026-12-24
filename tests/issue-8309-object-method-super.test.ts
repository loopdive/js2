// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "uses the invocation receiver for inherited getters, calls and setters",
  () =>
    agreesWithNode(
      `
var out = "";
Object.defineProperty(Object.prototype, "p", {get: function(){return this.x;}, set: function(v){this.x = v;}});
Object.prototype.m = function(n){return this.x + n;};
var obj = {x: 2, read(){return super.p;}, write(v){super.p = v;}, call(n){return super.m(n);}};
var other = {x: 7, read: obj.read, write: obj.write, call: obj.call};
out += other.read();
other.write(10);
out += ":" + other.call(5) + ":" + obj.x;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves reference evaluation and delayed key conversion in assignments",
  () =>
    agreesWithNode(
      `
var out = "";
var key = {toString: function(){out += "k";return "x";}};
var o = {put(){return super[(out += "n", key)] = (out += "v", 6);}};
var result = o.put();
out += ":" + result + ":" + o.x;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "keeps the home and receiver in a returned arrow",
  () =>
    agreesWithNode(
      `
var out = "";
Object.prototype.read = function(){return this.x;};
var a = {x:3, make(){return () => super.read();}};
var b = {x:7, make:a.make};
var f = b.make();
out += f() + ":" + a.make()();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "binds the home before parameter initialization and generator suspension",
  () =>
    agreesWithNode(
      `
var out = "";
Object.prototype.x = "x";
var obj = {read(v = super.x){return v;}, *g(){yield super.x;}};
var i = obj.g();
out += obj.read();
Object.prototype.x = "y";
out += i.next().value;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "distinguishes strict and sloppy failed writes",
  () =>
    agreesWithNode(
      `
var out = "";
var obj = {put(){super.p = 2;}, strictPut(){"use strict";super.p = 3;}};
Object.freeze(obj);
obj.put();
try {obj.strictPut();} catch(e) {out += e instanceof TypeError;}
out += ":" + typeof obj.p;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "executes a super call whose result is discarded",
  () =>
    agreesWithNode(
      `
Object.prototype.bump = function(){this.x += 1;};
var obj = {x: 1, method(){super.bump();}};
obj.method();
var out = String(obj.x);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "dispatches computed inherited methods with the actual receiver",
  () =>
    agreesWithNode(
      `
var o={x:1, m(k){return super[k]();}, has(k){return super[k]("x");}};
var out=o.m("to"+"String") + ":" + o.has("hasOwn"+"Property");
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "throws TypeError for an absent super method",
  () =>
    agreesWithNode(
      `
var out = "";var o={m(){super.missing();}};try{o.m();}catch(e){out+=e instanceof TypeError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "binds object literal getters and setters to their home",
  () =>
    agreesWithNode(
      `
var out="";Object.prototype.x=3;var a={get x(){return super.x;},set y(v){super.z=v;}};a.y=5;out+=a.x+":"+a.z;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

// (#8901) The forms the shared reference lowerings add.
it(
  "updates, deletes, optionally calls and spreads a call through super",
  () =>
    agreesWithNode(
      `
var o = {
  __proto__: { x: 1, m(...a) { return a.join("") + this.x; } },
  up() { super.x++; super.x += 5; super.y ??= 7; return this.x + ":" + this.y; },
  call(xs) { return super.m(...xs) + super.m?.(9) + super.none?.(9); },
  del() { try { delete super.x; } catch (e) { return e instanceof ReferenceError; } },
  assign() { [super.a, super["b"]] = [1, 2]; return this.a + this.b; },
};
var out = [o.up(), o.call([1, 2]), o.del(), o.assign()].join();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
