// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8895 — on the standalone Prepared path `super(…)` hands the class that `new` named to its parent as `new.target`
// (§13.3.7.1 step 5), and a derived constructor reads its own from its frame.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "every constructor of a chain, explicit or implicit, sees the class that new named",
    `class A { constructor() { this.a = new.target; } }
class B extends A { constructor() { const before = new.target; super(); this.b = new.target === before && before; } }
class C extends B {}
var a = new A(), b = new B(), c = new C();
var out = [a.a === A, b.a === B, b.b === B, c.a === C, c.b === C].join();`,
  ],
  [
    "a function as the heritage, and Reflect.construct with another new.target",
    `function F() { this.t = new.target; }
class B extends F { constructor() { super(); this.u = new.target; } }
var b = new B(), r = Reflect.construct(B, [], F);
var out = [b.t === B, b.u === B, r.t === F, r.u === F, r instanceof B].join();`,
  ],
  [
    "an arrow in a derived constructor, before and after super, and a construction among super's arguments",
    `function G() { this.t = new.target; }
class A { constructor(g) { this.g = g.t; this.a = (() => new.target)(); } }
class B extends A { constructor() { const read = () => new.target, early = read(); super(new G()); this.b = read(); this.c = early; } }
var b = new B();
var out = [b.g === G, b.a === B, b.b === B, b.c === B].join();`,
  ],
  [
    "a derived class of a built-in that reads new.target, and a call without new",
    `class E extends Error { constructor(m) { super(m); this.name = new.target.name; } }
class S extends E {}
class M extends Map { constructor(entries) { super(entries); this.kind = new.target.name; } }
function called() { return new.target; }
var e = new S("m"), m = new M([[1, 2]]);
var out = [e.name, e.message, e instanceof E, m.get(1), m.kind, typeof called()].join();
try { S("x"); } catch (error) { out += error.constructor.name; }`,
  ],
  [
    "a class nested in a function, whose constructor is a closure",
    `var out = (function (k) {
  class A { constructor() { this.t = new.target; } }
  class B extends A { constructor() { super(); this.k = k + new.target.name; } }
  class C extends B {}
  var c = new C();
  return [c.t === C, c.k].join();
})("k");`,
  ],
])("agrees with node: %s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);
