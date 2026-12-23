// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("Object.assign sets each source's own enumerable properties on the target, in order", async () => {
  await agreesWithNode(
    `
    var log = "";
    var target = { a: 1, set s(v) { log += "set" + v; } };
    var hidden = Object.defineProperty({ b: 6 }, "h", { value: 1, enumerable: false });
    var result = Object.assign(target, { a: 5, s: 2, get g() { log += "get"; return 7; } }, null, undefined, 3, true, hidden);
    var copied = Object.getOwnPropertyDescriptor(target, "g");
    var out = (result === target) + Object.keys(target).join() + target.a + target.b + log + ("h" in target);
    out += copied.writable + "" + (copied.get === undefined);
  `,
    true,
    runnerOptions(),
  );
}, 900000);

it("Object.assign throws for a nullish target and for a write the target refuses", async () => {
  await agreesWithNode(
    `
    var out = "";
    try { Object.assign(null, { a: 1 }); } catch (e) { out += (e instanceof TypeError); }
    try { Object.assign(undefined); } catch (e) { out += (e instanceof TypeError); }
    var frozen = Object.freeze({ a: 1 });
    try { Object.assign(frozen, { a: 2 }); } catch (e) { out += (e instanceof TypeError) + "" + frozen.a; }
    var partial = { before: 0 };
    Object.defineProperty(partial, "stop", { value: 1, writable: false });
    try { Object.assign(partial, { first: 1, stop: 2, after: 3 }); } catch (e) { out += Object.keys(partial).join(); }
  `,
    true,
    runnerOptions(),
  );
}, 900000);

it("Object.assign held as a value reads every argument of its call", async () => {
  await agreesWithNode(
    `
    var assign = Object.assign;
    var target = new Object();
    var result = assign(target, { a: 1 }, null, { b: 2 }, "", { c: 3 }, { a: 4 });
    var out = (result === target) + Object.keys(target).join() + target.a + target.b + target.c;
    out += assign.length + assign.name + Object.keys(Object.assign.call(null, {}, { d: 5 })).join();
    try { assign(); } catch (e) { out += (e instanceof TypeError); }
  `,
    true,
    runnerOptions(),
  );
}, 900000);

it("a typed-array source aborts at its own-key list, instead of copying nothing", async () => {
  for (const call of ["Object.assign({}, t);", "var assign = Object.assign; assign({}, {}, t);"])
    await abortsAtRunTime(`var t = new Uint8Array([5, 6]); ${call}`, runnerOptions());
}, 900000);
