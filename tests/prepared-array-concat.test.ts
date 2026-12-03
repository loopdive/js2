// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("observes the receiver constructor before elements, inherited getters in order, and preserves trailing holes", () =>
  agreesWithNode(
    `
    var order = "";
    var a = new Array(3);
    Object.defineProperty(Array.prototype, "0", {
      configurable: true, get: function () { order += "0"; delete this[1]; return 8; }
    });
    a[1] = 77;
    Object.defineProperty(a, "constructor", { get: function () { order += "C"; return undefined; } });
    var r = a.concat([4], new Array(2));
    delete Array.prototype[0];
    var out = order + ":" + r.length + ":" + r[0] + ":" + r[3] + ":" + r.hasOwnProperty("1") + ":" + r.hasOwnProperty("5");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  ));

it("boxes primitive receivers, leaves array-like arguments intact, and ignores inherited destination setters", () =>
  agreesWithNode(
    `
    var cat = Array.prototype.concat;
    var fake = {length: 2, 0: 71};
    var calls = 0;
    Object.defineProperty(Array.prototype, "0", {set: function () { calls++; }, configurable: true});
    var r = cat.call("ab", fake, 1, 2, 3, 4);
    delete Array.prototype[0];
    var out = String(r[0].valueOf()) + ":" + typeof r[0] + ":" + (r[1] === fake) + ":" + r[5] + ":" + calls;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  ));

it("throws the realm TypeError with the V8 message for a primitive array constructor", () =>
  agreesWithNode(
    `var a = [1]; a.constructor = 23; var out = "no error";
    try { a.concat(); } catch (e) { out = (e instanceof TypeError) + ":" + e.message; }`,
    true,
    runnerOptions(),
    freshRealmOut,
  ));

it("creates ordinary arrays when an assigned object or function has no species", () =>
  agreesWithNode(
    `var a = [1]; a.constructor = {}; var plain = a.concat();
    var called = false; function Other() { called = true; }
    a.constructor = Other; var custom = a.concat(2);
    var out = [Array.isArray(plain), plain[0], Array.isArray(custom), custom[1], called].join(":");`,
    true,
    runnerOptions(),
    freshRealmOut,
  ));

it("reads the builtin without invoking it when a source variable shadows Symbol", () =>
  agreesWithNode(
    'var Symbol = 1; var a = []; var fn = a.concat; if (typeof fn !== "function" || Symbol !== 1) throw 3; var out = "ok";',
    true,
    runnerOptions(),
    freshRealmOut,
  ));
