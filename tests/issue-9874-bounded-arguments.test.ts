// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const source = `
var out = "";
function note(v) { out += String(v) + ";"; }
function run() {
  "use strict";
  function choose(a) {
    note(a);
    return 1 < arguments.length && void 0 !== arguments[1] ? arguments[1] : "fallback";
  }
  function first(a) {
    a = "changed";
    if (arguments.length > 0) return arguments[0];
    return "empty";
  }
  function size() { return arguments["length"]; }
  note(choose(0)); note(choose(1, undefined)); note(choose(2, null));
  note(choose(3, false, 1)); note(choose(4, 0)); note(choose(5, "ok"));
  note(first()); note(first("original")); note(size()); note(size(1, 2, 3));

  function optional() { return arguments?.length + arguments?.["length"]; }
  function callee() { try { arguments.length(); } catch(e) { return e.name; } }
  note(optional(1,2)); note(callee());
  function changed() { arguments.length = 5; return arguments.length; }
  function removed() { delete arguments[0]; return arguments.length > 0 && arguments[0]; }
  function escape() { return () => arguments[0]; }
  function receiver() { return arguments.length > 0 && (arguments[0])(); }
  note(changed(1)); note(removed(11)); note(escape("captured")());
  note(receiver(function(){ return this.length; }, "tail"));

  var saved;
  Object.defineProperty(Object.prototype, "42", {configurable: true,
    get() { saved = this; return this.length; }
  });
  function maybe() { return arguments.length > 0 ? arguments[42] : "empty"; }
  function either() { return (arguments.length > 42 || arguments.length > 0) && arguments[42]; }
  try {
    note(maybe("original")); note(saved[0]); note(either(1,2)); note(saved[1]);
  } finally { delete Object.prototype[42]; }
}
run();
`;

describe("#9874 strict nested declarations reading arguments", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("uses the entry frame only when all reads are in bounds", async () => {
    const script = `var out="";function run(){"use strict";
      function choose(a){return 1<arguments.length && void 0 !== arguments[1]? arguments[1] : null;}
      function maybe(a){return 0<arguments.length ? arguments[1] : null;}
      function size(){return arguments.length;}
      out+=choose(0,2)+maybe(0,3)+size(1,2,3);}run();`;
    const { wat, errors } = await compileAfterRpc(script, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const calls = (i: number) => watCallTargets(wat!, watFunction(wat!, `run__closure_${i}`));
    const create = "native-realm:source-objects:js.object.create-arguments";
    expect(calls(0)).toContain("__closure_argument_extra");
    expect(calls(0)).not.toContain(create);
    expect(calls(1)).toContain(create);
    expect(calls(2)).toContain("__closure_arguments_length");
    expect(calls(2)).not.toContain(create);
  });
});
