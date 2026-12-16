// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("concat converts a borrowed receiver, then each argument left to right", () =>
  agrees(`
    var log = "";
    function v(name, text) { return { toString: function() { log += name; return text; } }; }
    var object = v("R", "r"); object.concat = String.prototype.concat;
    var out = object.concat(v("A", "a"), 1, null, undefined, v("B", "b")) + "|" + log;
  `));

it("concat through call and apply takes any number of arguments", () =>
  agrees(`
    var concat = String.prototype.concat;
    var out = concat.call(true) + concat.call(12, 3, 4, 5, 6) + concat.apply("x", ["y", "z"]) + concat.call(1, {}, 2.5);
  `));

it("concat rejects null and undefined receivers and propagates an abrupt conversion", () =>
  agrees(`
    var concat = String.prototype.concat; var out = "";
    try { concat.call(null, "a"); } catch (e) { out += String(e instanceof TypeError); }
    try { concat.call(undefined); } catch (e) { out += String(e instanceof TypeError); }
    try { concat.call("a", { toString: function() { throw "stop"; } }, { toString: function() { out += "late"; } }); }
    catch (e) { out += e; }
  `));

it("a typed string's concat reads the realm's current method", () =>
  agrees(`
    var s = "a"; var out = s.concat(1, {}, null);
    String.prototype.concat = function() { return "replaced"; };
    out += s.concat(2);
  `));
