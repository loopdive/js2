// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS, constant, I32, INPUT, instantiate, nullable, outcome, run } from "./helpers/neutral-programs.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#8456 linear memory runs the program passes", () => {
  it("and gets the compact records and guarded method calls WasmGC gets", async () => {
    const source = `
      "use strict";
      function Link(value) { this.value = value; this.next = null; this.last = false; }
      function link(value) { return new Link(value); }
      Link.prototype.sum = function () { return this.next ? this.value + this.next.sum() : this.value; };
      var list = link(1);
      list.next = link(2);
      if (list.sum() !== 3 || list.next.value !== 2) throw 1;
      Object.defineProperty(Link.prototype, "sum", { value: function () { return -1; } });
      if (list.sum() !== -1) throw 2;
      // The pass for compact records declines most small programs. With what follows it takes this one.
      var length = 0;
      function keys(value) {
        var names = Object.keys(value);
        for (var i = 0; i < names.length; i++) length += names[i].length;
      }
      keys(list);
      if (length !== 13) throw 3;
      new String("wrapper");`;
    const added = [];
    for (const backend of BACKENDS) {
      const result = await compile(source, { ...runnerOptions(), ...laneOptions(backend) }, undefined, "refuse");
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      instantiate(result.binary).__module_init!();
      const names = Buffer.from(result.binary).toString("latin1");
      added.push(new Set(names.match(/__create_compact_record|__guarded_method_\d+/g)));
    }
    expect([...added[0]!]).toEqual(
      expect.arrayContaining(["__create_compact_record", expect.stringMatching(/^__guarded/)]),
    );
    expect(added[1]).toEqual(added[0]);
  });
});

describe("#8456 a global starts from an earlier one", () => {
  /**
   * `held` starts as `start(boxes, shared)`: a sequence whose elements all are the box `shared` holds. `f` writes 9
   * through the element its argument names and answers what the first element holds.
   */
  const program =
    (element: "address" | "value", start: (boxes: number, shared: NeutralInstr) => NeutralInstr[]) =>
    (tx: PhysicalModuleReservations): void => {
      const fields = [{ name: "value", type: I32, mutable: true }];
      const box = tx.reserveType("box", { kind: "struct", name: "box", superTypeIdx: -1, fields }).typeIndex;
      const type: ValType = element === "address" ? nullable(box) : { kind: "anyref" };
      const boxes = tx.reserveType("boxes", { kind: "array", name: "boxes", element: type, mutable: true }).typeIndex;
      const [shared, held] = [box, boxes].map((typeIdx, index) =>
        tx.reserveGlobal(`global${index}`, `global${index}`, nullable(typeIdx), index === 1),
      );
      const f = tx.reserveFunction("f", "f", { params: [I32], results: [I32] });
      tx.freezeReservations();
      tx.defineExport("export:f", "f", f);
      tx.fillGlobal(shared!, [constant(7), { op: "record.new", type: box }]);
      tx.fillGlobal(held!, start(boxes, { op: "global.get", index: 0 }));
      const at = (index: NeutralInstr): NeutralInstr[] => [
        { op: "global.get", index: 1 },
        index,
        { op: "sequence.get", type: boxes },
        { op: "object.as", type: box },
      ];
      const value = { type: box, field: 0 };
      tx.fillFunction(f, {
        locals: [],
        body: [
          ...at(INPUT),
          constant(9),
          { op: "record.set", ...value },
          ...at(constant(0)),
          { op: "record.get", ...value },
        ],
      });
    };
  const filled = (type: number, shared: NeutralInstr): NeutralInstr[] => [
    shared,
    constant(3),
    { op: "sequence.new", type },
  ];
  const listed = (type: number, shared: NeutralInstr): NeutralInstr[] => [
    ...[shared, shared, shared],
    { op: "sequence.new_fixed", type, length: 3 },
  ];
  it.each([
    ["addresses, filled", program("address", filled)],
    ["values, filled", program("value", filled)],
    ["values, listed", program("value", listed)],
  ])("%s", (_name, build) => {
    for (const backend of BACKENDS) {
      const { f } = run(backend, build);
      expect([0, 2, 3].map((input) => outcome(() => f!(input)))).toEqual([9, 9, "trap"]);
    }
  });
});

describe("#8731 a chain of tail calls has one frame on both backends", () => {
  const DEPTH = 100000;
  it.each(BACKENDS)("through a function, function values, a method and a prototype: %s", async (backend) => {
    const source = `
function self(n) { "use strict"; return n === 0 ? 1 : self(n - 1); }
var even = function (n) { "use strict"; return n === 0 ? 2 : odd(n - 1, "extra"); };
var odd = function (n) { "use strict"; return n === 0 ? 3 : even(n - 1); };
class Walk { constructor() { this.end = 4; } go(n) { if (n === 0) return this.end; return this.go(n - 1); } }
function A() {} A.prototype.go = function (n, f) { "use strict"; if (n === 0) return 5; return f(n - 1, this); };
var back = function (n, a) { "use strict"; return a.go(n, back); };
if (self(${DEPTH}) !== 1 || even(${DEPTH}) !== 2 || even(${DEPTH + 1}) !== 3) throw 1;
if (new Walk().go(${DEPTH}) !== 4 || new A().go(${DEPTH}, back) !== 5) throw 2;`;
    const result = await compile(source, { ...runnerOptions(), ...laneOptions(backend) }, undefined, "refuse");
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    expect(() => instantiate(result.binary).__module_init!()).not.toThrow();
  });
});

describe("#8718 the table of the global object's keys", () => {
  it.each(BACKENDS)("answers for a key of every kind: %s", async (backend) => {
    const source = `
var alpha = 1; function beta() {} later = 3; var names = "";
for (var k in this) names += k + ",";
if (names.indexOf("alpha,") < 0 || names.indexOf("beta,") < 0 || names.indexOf("later,") < 0) throw 1;
if (names.indexOf("parseInt") >= 0 || !("parseInt" in this) || "gamma" in this) throw 2;
if (!this.hasOwnProperty("beta") || !this.propertyIsEnumerable("alpha")) throw 3;`;
    const result = await compile(source, { ...runnerOptions(), ...laneOptions(backend) }, undefined, "refuse");
    expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    expect(() => instantiate(result.binary).__module_init!()).not.toThrow();
  });
});
