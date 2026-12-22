// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { BACKENDS, constant, I32, INPUT, instantiate, nullable, outcome, run } from "./helpers/neutral-programs.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const ANY: ValType = { kind: "anyref" };

describe("#8456 linear memory runs the program passes", () => {
  it("and gets the guarded method calls WasmGC gets", async () => {
    const source = `
      "use strict";
      function Link(value) { this.value = value; this.next = null; }
      Link.prototype.sum = function () { return this.next ? this.value + this.next.sum() : this.value; };
      var list = null;
      for (var i = 1; i <= 4; i++) { var link = new Link(i); link.next = list; list = link; }
      if (list.sum() !== 10) throw 1;
      list.next = null;
      if (list.sum() !== 4) throw 2;
      Link.prototype.sum = function () { return -1; };
      if (list.sum() !== -1) throw 3;`;
    const calls = [];
    for (const [backend, target] of [["wasmgc", "standalone"] as const, ["linear", "linear"] as const]) {
      const result = await compile(source, { ...runnerOptions(), backend, target }, undefined, "refuse");
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      instantiate(result.binary).__module_init!();
      calls.push(
        new Set(
          Buffer.from(result.binary)
            .toString("latin1")
            .match(/__guarded_method_\d+/g),
        ),
      );
    }
    expect(calls[0]!.size).toBeGreaterThan(0);
    expect(calls[1]).toEqual(calls[0]);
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
