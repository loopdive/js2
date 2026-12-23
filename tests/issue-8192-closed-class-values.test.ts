// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("creates fresh nested class defaults and respects a supplied constructor", async () => {
  await agreesWithNode(
    `
class Factory {
  make({ C = class { m(x) { return x; } } }) { return C; }
}
var f = new Factory();
var a = f.make({}), b = f.make({});
var out = a.name + "|" + (a !== b) + "|" + (a.prototype !== b.prototype) +
  "|" + (a.prototype.m !== b.prototype.m) + "|" + new a().m(7) + "|" + (f.make({ C: b }) === b);
`,
    true,
    runnerOptions(),
  );
}, 180000);

it("preserves explicit class names and static name overrides", async () => {
  await agreesWithNode(
    `
class Factory {
  static make([a = class {}, b = class Named {}, c = class { static name() { return 7; } }]) {
    return a.name + "|" + b.name + "|" + c.name();
  }
}
var out = Factory.make([]);
`,
    true,
    runnerOptions(),
  );
}, 180000);

// (#8329) A nested class that needs the enclosing activation captures it: its members are closures.
it("gives nested classes the enclosing activation", async () => {
  await agreesWithNode(
    `
    var r = [];
    function make1(x) { return class { m() { return x; } }; }
    function make2(x) { return class { m(y = x) { return y; } }; }
    function make3(x) { return class { [x]() { return 3; } }; }
    function make4(x) { return class extends x {}; }
    function B() { this.b = 4; }
    r.push(new (make1(1))().m(), new (make2(2))().m(), new (make3("k"))().k(), new (make4(B))().b);
    var out = r.join();
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("gives closure-owned defaults fresh methods and preserves an explicit static name", async () => {
  await agreesWithNode(
    `
    var make = ({C = class { static name() { return 7; } m(x) { return x; } }}) => C;
    var a = make({}), b = make({});
    var out = "" + a.name() + "|" + (a !== b) + "|" + (a.name !== b.name) +
      "|" + (a.prototype.m !== b.prototype.m) + "|" + new a().m(9) + "|" + (make({C: b}) === b);
  `,
    true,
    runnerOptions(),
  );
}, 180000);

it("captures the surrounding closure parameter in a method", async () => {
  await agreesWithNode(
    "var make = (x) => class { static name() { return x; } }; var out = '' + make(3).name() + make(5).name();",
    true,
    runnerOptions(),
  );
}, 180000);
