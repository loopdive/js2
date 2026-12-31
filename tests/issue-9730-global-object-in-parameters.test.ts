// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9730) Built-ins a program reaches without spelling them where it reads them: off the global object behind a
// parameter or by a computed key, by a method's second name, and the global object in a method run without a receiver.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const HELPERS = `var out = "";
function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;
const agree = (rows: Record<string, string>) => {
  for (const [title, body] of Object.entries(rows))
    it(title, () => agreesWithNode(HELPERS + body, true, runnerOptions(), scriptRealmOut), SLOW);
};

describe("#9730 the global object behind a parameter", () => {
  agree({
    "of a function called at once, taken apart": `(function (global) {
        const { Map, Reflect, WeakMap: Weak } = global;
        const { apply } = Reflect;
        out += apply(Map.prototype.get, new Map([[1, 2]]), [1]) + typeof Weak + (global.Set === Set);
        global.shared = 7;
      })(this);
      out += shared;`,
    "of a declared function and an arrow function, beside other arguments": `
      function size(n, root) { return new root.Set([n, n]).size; }
      out += size(3, globalThis) + ((name, g) => typeof g.DataView + name)("x", this);`,
    "that some calls give another object": `
      function maker(root) { return new root.Map([[1, 2]]).size; }
      out += maker({ Map: function () { this.size = "mine"; } }) + maker(this);`,
  });
});

describe("#9730 a computed key of the global object", () => {
  agree({
    "out of a list, and of an object's keys": `
      var names = ["EvalError", "TypeError"], methods = { Number: ["toFixed"], Date: ["getTime"] };
      for (var i = 0; i < names.length; i++) out += new this[names[i]]("m").name;
      for (var c in methods) out += typeof this[c].prototype[methods[c][0]];`,
    "a constructor's own name, written": `var Real = Int8Array;
      this[Real.name] = function () { this.length = "mine"; };
      out += new Int8Array(2).length; this[Real.name] = Real; out += new Int8Array(2).length;`,
    "beside arithmetic on a built-in's result, which stays the built-in's": `var foo = 1, k = "foo", x = this[k];
      function sum() { var s = 0; for (var i = 0; i < 3; i++) s += Math.abs(-i); return s; }
      function step(i) { i = Math.max(i, 2); while (i < 5) i = Math.floor(i + 1); return i; }
      out += [sum(), step(1), x, typeof this[k + ""]].join();`,
  });
});

describe("#9730 `with` beside a computed key of the global object", () => {
  const WRITE = `var k = "zz", v = 1; globalThis[k] = 4; globalThis.Math = Math;`;
  agree({
    "over the global object": `${WRITE} with (globalThis) { v++; out += v + zz + typeof Map; }`,
    "over an object that has a built-in's name, and one that has none": `${WRITE}
      with ({ Math: 7 }) out += Math + typeof JSON + typeof globalThis;
      with ({}) { out += Math.max(1, 2) + parseInt("9"); Math = 3; out += (function () { return Math; })(); }
      out += Math;`,
  });
});

describe("#9730 the second names of methods", () => {
  agree({
    "called by a computed key": `
      var name = "trimLeft", names = ["trimRight", "toGMTString"];
      out += "[" + " a "[name]() + "]" + " a "[names[0]]().length + new Date(0)[names[1]]();
      out += thrown(function () { String.prototype[name].call(null); });`,
    "with the name and the value of the first": `
      var name = "trimLeft"; out += String.prototype[name].name + (String.prototype[name] === "".trimStart);`,
  });
});

describe("#9730 a method that runs without its receiver", () => {
  const METHOD = `var prop = "global"; var o = { prop: "own", f: function () { return this.prop; } }, g;`;
  agree({
    "called as the value of an operator": `${METHOD}
      out += [o.f(), (true ? o.f : null)(), (0, o.f)(), (g = o.f)(), (null || o.f)(), (o.f)()].join();`,
    "as the tag of a template": `${METHOD} out += o.f\`\` + (true ? o.f : null)\`\`;`,
    "functions that are no methods": `var prop = "global"; function f() { return this.prop; }
      out += [(0, f)(), (true ? f : 0)(), (0, function () { return this.prop; })()].join();
      out += (function () { return this.prop; })\`\`;`,
    "a declared function as a tag": `var prop = "global"; function f() { return this.prop; } out += f\`\`;`,
  });
});

describe("#9730 a Set method asks a proxy for the other set", () => {
  agree({
    "size, has and keys, in this order": `
      var log = [], other = new Proxy(new Map([[1, 0], [5, 0]]), {
        get: function (target, key) { log.push(key); var v = target[key]; return typeof v === "function" ? v.bind(target) : v; },
      });
      out += [...new Set([1, 2]).union(other)].join() + log.join() + new Set([1]).isSubsetOf(other);
      out += [...new Set([1, 2]).difference(other)].join() + thrown(function () { new Set().union(new Proxy({}, {})); });`,
  });
});
