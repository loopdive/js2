// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("forEach snapshots length, observes inherited and newly created properties, and passes the receiver and thisArg", () =>
  agrees(`
    var object = Object.create({1:"p"}); object[0] = "a"; object.length = 4;
    var context = {}; var log = "";
    var answer = Array.prototype.forEach.call(object, function(v, i, o) {
      log += v + String(i) + String(this === context) + String(o === object);
      if (i === 0) { o[3] = "d"; o[4] = "e"; o.length = 5; }
    }, context);
    var out = log + String(answer);
  `));

it("every skips holes and stops before reading the property after the first falsy callback", () =>
  agrees(`
    var a = {1:"good", 2:"stop", length:4};
    Object.defineProperty(a, "3", {get: function() {throw 9;}});
    var log = "";
    function test(v, i) {log += String(i); return v === "good";}
    var out = String(Array.prototype.every.call(a, test)) + log + String([].every(test));
  `));

it("reads length before rejecting the callback, including on an empty borrowed receiver", () =>
  agrees(`
    var log = "";
    var object = {get length() {log += "L"; return 0;}};
    try { Array.prototype.forEach.call(object, 3); } catch (e) {log += String(e instanceof TypeError);}
    try { Array.prototype.every.call(object); } catch (e) {log += String(e instanceof TypeError);}
    var out = log;
  `));

it("dispatches a replacement normally and propagates an abrupt callback from the direct array method", () =>
  agrees(`
    var object = {}; object.a = [3, 5, 7]; var a = object.a;
    var method = a.every; a.every = function() { return "own"; };
    var out = a.every() + String(method.call(a, function(v) { return v > 0; }));
    try { a.forEach(function(v) { out += String(v); if (v === 5) throw "stop"; }); }
    catch (e) { out += e; }
  `));

it("filter reads length and checks the callback before creating its result, then defines selected elements densely", () =>
  agrees(`
    var log = "";
    var object = Object.create({1:"p"}); object[0] = "a"; object[3] = "d"; object.length = 5;
    var context = {};
    var kept = Array.prototype.filter.call(object, function(v, i, o) {
      log += v + String(i) + String(this === context) + String(o === object);
      if (i === 0) { o[4] = "e"; o.length = 9; }
      return v !== "d";
    }, context);
    try { Array.prototype.filter.call({get length() {log += "L"; return 0;}}); } catch (e) {log += String(e instanceof TypeError);}
    var out = log + kept.join() + String(kept.length) + String(Array.isArray(kept)) + String(kept !== object);
  `));

it("filter reads an array receiver's constructor and propagates an abrupt callback", () =>
  agrees(`
    var a = [1, 2, 3, 4]; var log = "";
    var b = a.filter(function(v) { return v % 2 === 0; });
    a.constructor = 5;
    try { a.filter(function() { return true; }); } catch (e) { log += String(e instanceof TypeError); }
    a.constructor = undefined;
    try { a.filter(function(v) { if (v === 3) throw "stop"; return true; }); } catch (e) { log += e; }
    var out = log + b.join("|") + String(b.length);
  `));
