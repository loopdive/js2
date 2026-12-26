// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watFunction } from "./helpers/wat-functions.js";

const program = `
var out = "";
function show(o) { out += Object.keys(o).join() + "/" + o.label + "/" + o.q + ";"; }
class Packet {
  a; i; q; b; c; d; e; f; g; h; j; label = "ok";
  #id = "private";
  observed = show(this);
  q = this.label;
  read() { return this.#id; }
}
Object.defineProperty(Packet.prototype, "i", { set(v) { out += "setter"; } });
var p = new Packet(), other = new Packet();
out += p.read() + JSON.stringify(Object.getOwnPropertyDescriptor(p, "i"));
delete p.i; p.i = "again"; delete p.b; p.b = 4;
show(p); show(other);
var partial;
class Partial {
  #capture = (partial = this, Object.defineProperty(this, "c", { value: 42 }));
  a; b; c; d; e; f;
}
try { new Partial(); } catch(e) { out += e instanceof TypeError; }
show(partial); out += partial.c;
class Locked {
  #lock = Object.preventExtensions(this);
  a; b; c; d; e; f;
}
try { new Locked(); } catch(e) { out += e instanceof TypeError; }
var target;
class Base { constructor() { return target; } }
class Child extends Base { a; b; c; d; e; f; label = "last"; }
target = { first: 1, b: 2 }; show(new Child());
target = Object.preventExtensions({});
try { new Child(); } catch (e) { out += e instanceof TypeError; }
target = new Proxy({}, { defineProperty(t,k,d) { out += k; return k !== "d"; } });
try { new Child(); } catch (e) { out += e instanceof TypeError; }
`;

// A read through a large prototype can be served by a saved receiver view.
// Shadowing the property must retire that view before the next read.
const prototypeReads = (keys: number) => `
"use strict";
var out = "";
class View {
  #previous = this.readX();
  x; y; z; w; p; q; r; s; t; u; v; label = "ok";
  previous() { return this.#previous; }
}
var fill = View.prototype;
${Array.from({ length: keys }, (_, i) => `fill.f${i} = ${i};`).join("\n")}
fill.x = 42;
fill.readX = function () { return this.x; };
fill.readMore = function () { return this.f1 + this.f2 + this.f3 + this.f4 + this.f5 + this.f6 + this.f7 + this.f8; };
var instance = new View();
out += instance.previous() + "/" + instance.readX() + "/" + instance.readMore();
`;

describe("#9772 consecutive public field definitions", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(program, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
  it("leaves field definitions intact where receiver views may cache inherited values", async () => {
    await agreesWithNode(prototypeReads(128), true, runnerOptions(), freshRealmOut);
    const table = /\barray\.new_fixed \d+ 32\b/;
    const initializer = async (keys: number) => {
      const { wat, errors } = await compileAfterRpc(prototypeReads(keys), { ...runnerOptions(), emitWat: true });
      expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
      return watFunction(wat!, "View.<instance-initializer>");
    };
    expect(await initializer(0)).toMatch(table);
    expect(await initializer(128)).not.toMatch(table);
  });
});
