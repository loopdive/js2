// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("keeps an escaped sloppy parameter and its own writable data descriptor in sync", () =>
  agreesWithNode(
    `
  var read, write;
  var make = function(a) {
    read = function() { return a; };
    write = function(v) { a = v; };
    return arguments;
  };
  var args = make(1), out = "";
  write(6);
  out += Object.getOwnPropertyDescriptor(args, "0").value;
  var child = Object.create(args);
  out += child[0];
  child[0] = 4;
  out += read();
  args[0] = 7;
  out += read();
  Object.defineProperty(args, "0", { writable: false });
  write(9);
  out += args[0];
`,
    true,
    runnerOptions(),
  ));

it("severs the map only after a successful deletion or descriptor transition", () =>
  agreesWithNode(
    `
  var f = function(a) {
    var args = arguments, out = "";
    Object.defineProperty(args, "0", {configurable:false});
    out += delete args[0];
    try { Object.defineProperty(args, "0", { get:function(){ return 12; } }); } catch(e) {}
    a = 4; out += args[0];
    Object.defineProperty(args, "0", {value:8});
    Object.defineProperty(args, "0", {writable:false});
    out += a; a = 10; out += args[0]; return out;
  };
  var g = function(a) { var x = arguments; delete x[0]; x[0] = 7; return a; };
  var h = function(a) { var x = arguments; Object.defineProperty(x, "0", {get:function(){return 5}}); a=9; return x[0]; };
  var out = f(1) + g(1) + h(1);
`,
    true,
    runnerOptions(),
  ));

it("maps only supplied rightmost formal names and recognizes a template ending the directive prologue", () =>
  agreesWithNode(
    `
  var f = function(a,a) { var x = arguments; a = 4; return x[0]+":"+x[1]+":"+x.length; };
  var g = function(a) { \`ignored template\`; "use strict"; var x=arguments; a=4; return x[0]; };
  var h = function(a) { "a directive"; "use strict"; var x=arguments; a=4; return x[0]; };
  var out = f(1,2)+","+f(1)+","+f()+","+g(undefined)+","+h(1);
`,
    true,
    runnerOptions(),
  ));

it("writes the new descriptor value to the binding before removing a nonconfigurable mapping", async () => {
  // ECMA-262 §10.4.4.2 step 7.b. Node 25.9.0 leaves the formal at 4 in this combined descriptor case.
  const source = `
    var f = function(a) {
      var args = arguments;
      Object.defineProperty(args, "0", {configurable:false});
      a = 4;
      Object.defineProperty(args, "0", {value:8,writable:false});
      var result = a; a = 9;
      return result === 8 && args[0] === 8;
    };
  `;
  expect(await runPrepared(source + "if (!f(1)) throw 1;", runnerOptions())).toBe("returned");
  expect(await runPrepared(source + "if (f(1)) throw 1;", runnerOptions())).toBe("threw");
});

it("preserves mapped bindings across growth, hoisted declarations, sealing and freezing", () =>
  agreesWithNode(
    `
  var f = function(a) {
    var args = arguments;
    var a = 2;
    for (var i = 0; i < 32; ++i) args["key"+i] = i;
    Object.seal(args);
    args[0] = 3;
    var before = a;
    a = 4;
    Object.freeze(args);
    a = 5;
    return before + ":" + args[0];
  };
  var g = function(a){ var args = arguments; function a(){return 3;} return args[0](); };
  var out = f(1) + ":" + g(1);
`,
    true,
    runnerOptions(),
  ));

it("reads the parameter once before a compound right side detaches the public index", () =>
  agreesWithNode(
    `
  var f = function(a) {
    var obj = arguments;
    var change = function() { Object.defineProperty(obj,"0",{writable:false}); return 4; };
    var previous = a++;
    a += change();
    return previous + ":" + a + ":" + obj[0];
  };
  var out = f(3);
`,
    true,
    runnerOptions(),
  ));
