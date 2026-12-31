// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const source = `
var out = "";
function note(v) { out += String(v) + ";"; }
function piece(s) { return typeof s === "string" ? s.slice(1, -1) : s; }
function put(o, s, v) {
  const key = piece(s);
  var was = o[key];
  o[key] = v;
  return was;
}
function once(o,s) { return o[piece(s)]; }
function mixed(o,s) {
  const k = piece(s);
  note(k);
  return o[k] === o[k];
}
var table = {};
// Distinct strings with the same FNV-1a hash.
note(put(table, "[uwxqzevt]", 1));
note(put(table, "[rlttrteo]", 2));
for (var j=0; j<48; j++) put(table, "[name" + j + "]", j);
note(put(table, "/uwxqzevt/", 3));
note(once(table, "/rlttrteo/"));
note(once(table, "/name31/"));
note(mixed(table, "/name20/"));
note(put(table, "[🍪\\ud800]", 4));
note(once(table, "/🍪\\ud800/"));
var parent = {get x(){note("get");return 9;}, set x(v){note("set");note(v);}};
note(put(Object.create(parent), "[x]", 5));
function identity(k) { return k; }
function update(o,x,v) {
  const key=identity(x);
  note(o[key]);
  o[key]=v;
}
var count = 0;
var changing = {toString(){note(++count); return count === 1 ? "before" : "after";}};
table.before = 7;
update(table,changing,8);
note(table.before); note(table.after);
var sym=Symbol("s");
update(table,sym,11); note(put(table, sym, 22)); note(table[sym]);
update(table,32,12); note(table["32"]);
update(table,null,13); note(table.null);
`;

describe("Repeated computed keys", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("only prepares a call result shared exclusively by key operands", async () => {
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    const preparations = (name: string) =>
      watCallTargets(wat!, watFunction(wat!, name)).filter((t) => t.endsWith(":js.object.keep-key-hash"));
    expect(preparations("put")).toHaveLength(1);
    expect(preparations("update")).toHaveLength(1);
    expect(preparations("once")).toHaveLength(0);
    expect(preparations("mixed")).toHaveLength(0);
  });
});
