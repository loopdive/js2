// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const properties = (length: number) => Array.from({ length }, (_, i) => `k${i}: ${i}`).join(", ");
const boundary = `${properties(178)}, edge: mark(v)`;

const source = `
var out = "";
var n = 0;
var input = { get x() { out += "x"; return ++n; }, get y() { out += "y"; return ++n; } };
function action(o) { return { type: o.x }; }
function pair(o) { return { type: o.x, extra: o.y }; }
function caught(o) {
  try { return { type: o.x, extra: o.y }; } catch (e) { out += e; }
}
Object.defineProperty(Object.prototype, "type", { set(v) { out += "setter"; }, configurable:true });
var first = action(input);
var second = pair(input);
out += first.type;
out += JSON.stringify(second);
try {
  pair({ get x() { out += "first"; return 0; }, get y() { out += "second"; throw "late"; } });
} catch (e) { out += e; }
caught({ get x() { out += "before"; throw "stop"; }, get y() { out += "after"; } });
var duplicate = { type: input.x, type: input.y };
out += JSON.stringify(duplicate);
delete Object.prototype.type;
class Visible {
  a = 1; b = 2; c = 3; d = 4;
  ${Array.from({ length: 45 }, (_, i) => `k${i};`).join(" ")}
  e = observe(this);
}
function observe(self) { return Object.keys(self).join(); }
out += new Visible().e;

function mark(v) { out += v; if (v < 0) throw "stop"; return v; }
function exact(v) { return { ${boundary} }; }
function large(v) { return { ${boundary}, tail: mark(2) }; }
function repeatFirst(v) { return { ${properties(33)}, k0: mark(v) }; }
function overwrite(v) { return { ${properties(80)}, k33: mark(v), tail: mark(3) }; }
Object.defineProperty(Object.prototype, "edge", { set(v) { out += "setter"; }, configurable:true });
var full = exact(4);
full.extra = 5;
out += JSON.stringify(full);
var wide = large(1);
out += JSON.stringify(wide);
try { large(-1); } catch (e) { out += e; }
var repeated = repeatFirst(9);
out += JSON.stringify(repeated);
var changed = overwrite(8);
out += JSON.stringify(changed);
delete Object.prototype.edge;
`;

describe("#9860 literal values produced by calls", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
  it("stops a private literal table at a handler, repeated key or the 256-slot limit", async () => {
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    for (const [name, size, remaining] of [
      ["action", 8, 0],
      ["pair", 8, 0],
      ["caught", 0, 2],
      ["exact", 256, 0],
      ["large", 256, 1],
      ["repeatFirst", 64, 1],
      ["overwrite", 128, 2],
    ] as const) {
      const body = watFunction(wat!, name);
      const calls = watCallTargets(wat!, body);
      expect(
        calls.filter((n) => n === "__ordinary_object_define_data"),
        name,
      ).toHaveLength(remaining);
      const tables = [...body.matchAll(/\barray\.new_fixed \d+ (\d+)/g)].map((match) => Number(match[1]));
      expect(tables, name).toEqual(size ? [size] : []);
    }
    // A guarded class run still stops at 32 fields. The 45 empty fields together would need 128 slots.
    expect(watFunction(wat!, "Visible.<instance-initializer>")).toMatch(/\barray\.new_fixed \d+ 64\b/);
  });
});
