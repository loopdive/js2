// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const join = `
function names(o) {
  var key, s = "";
  for (key in o) o[key] && (s && (s += "::"), s += key);
  return s;
}
`;

it("batches a conditional separator only when its result is private", async () => {
  const { wat, errors } = await compileAfterRpc(
    join +
      `
    function visible(o) {
      var key, s = "", seen = "";
      for (key in o) { seen = s && (s += "::"); s += key; }
      return seen;
    }
    var obj = {a:1,b:2};
    var out = names(obj) + visible(obj);
  `,
    { ...runnerOptions(), emitWat: true },
  );
  expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
  const calls = (fn: string) => watCallTargets(wat!, watFunction(wat!, fn));
  expect(calls("names")).toContain("__str_concat_3");
  expect(calls("visible")).not.toContain("__str_concat_3");
});

const cases =
  join +
  `
  function words() {
    var s = "", part;
    for (var i = 0; i < arguments.length; i++) {
      part = arguments[i];
      if (typeof part === "string") { s && (s += "/"); s += part; }
    }
    return s;
  }
  var out = "";
  var o = Object.create({inherited:true});
  o[12] = true; o[1] = true; o[""] = true; o["β"] = true; o["🐚"] = 1;
  o[Symbol("hidden")] = 1;
  out += names(o) + "|" + names({"":1,a:0,b:1}) + "|" + names({});
  out += words("", "a", "", "🐚", 3, "β") + words("x", "y");

  function alias(o) {
    var key, s="X";
    for (key in o) { s && (s+=":"); s+=s; }
    return s;
  }
  function doubled(o) {
    var s="", key;
    for (key in o) { s+=key; s+=s; }
    return s;
  }
  function observe(o) {
    var key, s="A";
    var part={toString(){out += "["+s+"]"; return key;}};
    for(key in o){ s && (s+=":"); s+=part; }
    return s;
  }
  function replaced(o) {
    var key, s="";
    for(key in o){ if(key === "a") key=42; s && (s+="-"); s+=key; }
    return s;
  }
  var pair={a:1,b:1};
  out += alias(pair) + doubled(pair).length;
  out += names("foo") + names({a:1, get b(){return true;}});
  var observed=observe(pair);
  out += observed + replaced(pair);
`;

for (const backend of ["wasmgc", "linear"] as const)
  it(
    "preserves complete text, enumeration and conversion order on " + backend,
    async () => {
      await agreesWithNode(cases, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    60000,
  );

// A proxy selects a different enumeration contract for every loop in the program.
it("lets proxy traps choose the included names", async () => {
  await agreesWithNode(
    join +
      `
    var trace="";
    var out = names(new Proxy({a:1,b:2}, {get(t,k){ trace+=k; return k !== "a"; }})) + trace;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 60000);
