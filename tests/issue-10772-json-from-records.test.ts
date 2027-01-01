// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10772: objects with fixed fields are written as JSON as Node writes them, and stay what they were. */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const RECORDS = `
  var out = "";
  function put(f) { var t; try { t = JSON.stringify(f()); } catch (e) { t = e.name; } out += t + ";"; }
  // Each twice: the first time makes the names of the members, the second one uses them.
  function twice(text, change) {
    for (var i = 0; i < 2; i++) put(function () { var o = JSON.parse(text); if (change) change(o); return [o, o]; });
  }
  twice('{}');
  twice('{"id":1,"name":"a","ok":true,"no":null,"half":0.5,"list":[1,{"id":2}],"at":{"x":-1,"y":1e21}}');
  // Names with escapes, an empty one, one beyond Latin, a long one, a lone surrogate.
  twice('{"a\\\\"b":1,"\\\\n":2,"":3,"\\u00fc\\u6f22":4,"' + "k".repeat(70) + '":5,"\\\\ud800":6}');
  // Names that are indexes come first, those that only start with a digit do not.
  twice('{"b":1,"2":2,"a":3,"1":4}');
  twice('{"b":1,"2x":2,"01":3,"4294967295":4}');
  // More names than have a field of their own.
  var many = {}; for (var i = 0; i < 40; i++) many["n" + i] = i % 3 ? i : "t" + i;
  twice(JSON.stringify(many));
  // Values without a text, at the front, in between and alone.
  twice('{"a":1,"b":2,"c":3}', function (o) { o.a = undefined; o.c = function () {}; });
  twice('{"a":1}', function (o) { o.a = undefined; });
  twice('{"a":1,"b":2}', function (o) { delete o.a; o.a = 3; });
  twice('{"a":1,"b":2}', function (o) { o.c = NaN; o[Symbol("s")] = 1; });
  twice('{"a":1,"b":2}', function (o) { o.b = new Date(0); });
  twice('{"a":1,"b":{"c":1}}', function (o) { o.b.toJSON = function (k) { return "json " + k; }; });
  twice('{"toJSON":1,"b":2}');
  twice('{"a":1,"b":2}', function (o) { Object.defineProperty(o, "a", { enumerable: false }); });
  twice('{"a":1,"b":2}', function (o) { Object.defineProperty(o, "a", { get: function () { return 7; } }); });
  twice('{"a":1,"b":2}', Object.freeze);
  // The same names with another prototype, before and after the names are known.
  twice('{"a":1,"b":2}', function (o) { Object.setPrototypeOf(o, { toJSON: function () { return "inherited"; } }); });
  twice('{"a":1,"b":2}', function (o) { Object.setPrototypeOf(o, null); });
  twice('{"a":1,"b":2}');
  Object.prototype.toJSON = function () { return "all"; };
  twice('{"a":1,"b":2}');
  delete Object.prototype.toJSON;
  twice('{"a":1,"b":2}', function (o) { o.b = o; });
  var deep = "1"; for (var i = 0; i < 260; i++) deep = '{"d":' + deep + "}";
  twice(deep);
  // Written objects are read, changed and listed as before.
  var o = JSON.parse('{"a":1,"b":{"c":"x"}}'), first = JSON.stringify(o);
  o.a++; o.b.c += "y"; o.d = [o.a];
  out += first + JSON.stringify(o) + Object.keys(o) + o.a + o.b.c + JSON.stringify(o, null, 1) + JSON.stringify(o, ["d"]);
  delete o.b;
  out += JSON.stringify(o) + ("b" in o);
`;

// The object with 128 names is what makes the instances of a constructor records of the same kind.
const wide = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const CONSTRUCTORS = `
  (function (o) { ${wide} delete o.wide0; })({});
  var out = "";
  function P(b) { this.a = 1; this.b = b; this.c = 0.5; }
  function Q(b) { this.b = b; this.a = 2; this.c = "q"; }
  function make(i) { return new [P, Q][i % 2](i); }
  function put(v) { out += JSON.stringify(v) + ";"; }
  function both() { var o = JSON.parse('{"a":1,"b":2,"c":3}'); put([make(0), make(1), o, make(2), o]); o.b = -0; o.c = "x"; put(o); }
  both(); both();
  P.prototype.toJSON = function () { return this.b; };
  both();
`;

describe.each(["wasmgc", "linear"] as const)("records as JSON on %s", (backend) => {
  const options = { ...runnerOptions(), target: backend === "linear" ? "linear" : "standalone", backend } as const;
  it.each(Object.entries({ parsed: RECORDS, constructed: CONSTRUCTORS }))(
    "writes %s ones as Node does",
    async (_name, source) => {
      const { wat } = await compileAfterRpc(source, { ...options, emitWat: true });
      expect(wat).toContain("__wide_json");
      await agreesWithNode(source, false, options, freshRealmOut);
    },
    120_000,
  );
});
