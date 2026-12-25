// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import type { PhysicalModulePrefix } from "../src/wasm/physical/module-prefix.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";

const F64 = { kind: "f64" } as const satisfies ValType;
const toNumber = { params: [], results: [F64] };
const constant = (value: number): Instr[] => [{ op: "f64.const", value }];
const pair = (name: string, field: ValType = F64) => ({
  kind: "struct" as const,
  name,
  fields: [{ name: "x", type: field, mutable: false }],
});
const list = (name: string) => ({
  name,
  fields: [{ name: "next", type: { kind: "ref_null", self: true } as const, mutable: true }],
});

/** What library and program both ask for. `names` differ from text to text, as numbered names do. */
function reserveShared(tx: PhysicalModuleReservations, names: string) {
  return {
    list: tx.reserveSelfReferentialStructType("list", list(`list${names}`)),
    pair: tx.reserveType("pair", pair(`pair${names}`)),
    one: tx.reserveFunction("one", `one${names}`, toNumber),
    count: tx.reserveGlobal("count", `count${names}`, F64, true),
    thrown: tx.reserveTag("thrown", { params: [F64], results: [] }, { kind: "defined", name: `thrown${names}` }),
  };
}

function fillShared(tx: PhysicalModuleReservations, shared: ReturnType<typeof reserveShared>, one = 1, local = "a") {
  tx.fillFunction(shared.one, { locals: [{ name: local, type: F64 }], body: constant(one) });
  tx.fillGlobal(shared.count, constant(0));
  tx.declareFunctionReference(shared.one);
}

function library(extra?: (tx: PhysicalModuleReservations) => () => void): PhysicalModulePrefix {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const shared = reserveShared(tx, "");
  const own = tx.reserveFunction("library:unit", "unit", toNumber, "program");
  const fillExtra = extra?.(tx);
  tx.freezeReservations();
  fillShared(tx, shared);
  tx.fillFunction(own, { locals: [], body: constant(7) });
  fillExtra?.();
  tx.seal();
  return tx.prefix();
}

function program(prefix = library()) {
  const module = createEmptyModule();
  return { module, tx: new PhysicalModuleReservations(module, "gc", prefix) };
}

describe("a module on top of a library", () => {
  it("keeps the library's places and appends its own", () => {
    const { module, tx } = program();
    const shared = reserveShared(tx, "2");
    const own = tx.reserveFunction("program:unit", "main", toNumber, "program");
    tx.freezeReservations();
    expect(tx.physicalIndex(shared.one)).toBe(0);
    expect(tx.physicalIndex(own)).toBe(2);
    fillShared(tx, shared, 1, "renamed");
    tx.fillFunction(own, { locals: [], body: [{ op: "call", funcIdx: shared.one.handle }] });
    tx.assertCompletedReservation(shared.one);
    const census = tx.seal();
    expect(module.functions.map((fn) => fn.name)).toEqual(["one2", "unit", "main"]);
    expect(module.functions.map((fn) => fn.body.length)).toEqual([1, 0, 1]);
    expect(module.declaredFuncRefs).toEqual([shared.one.handle]);
    expect(census.functions).toBe(3);
  });

  it("leaves the library as it is for the next program", () => {
    const prefix = library();
    const before = structuredClone(prefix);
    const [first, second] = [program(prefix), program(prefix)];
    for (const [{ tx }, names] of [
      [first, "1"],
      [second, "2"],
    ] as const) {
      const shared = reserveShared(tx, names);
      tx.freezeReservations();
      fillShared(tx, shared);
      tx.seal();
    }
    first.tx.verifyLayout();
    expect(first.module.types).toContainEqual(pair("pair1"));
    expect(second.module.types).toContainEqual(pair("pair2"));
    expect(prefix).toEqual(before);
  });

  it("needs nothing of what the library holds", () => {
    const { tx } = program();
    tx.freezeReservations();
    expect(tx.seal().functions).toBe(2);
  });

  it("answers a signature of the library and appends another", () => {
    const { module, tx } = program();
    const before = module.types.length;
    tx.internFunctionType([], [F64]);
    expect(module.types.length).toBe(before);
    expect(tx.internFunctionType([F64, F64], [])).toBe(before);
  });

  it("declares a reference the library does not declare", () => {
    const prefix = library();
    const unit = prefix.resources.findIndex(({ key }) => key === "library:unit");
    expect(unit).toBeGreaterThan(0);
    const { module, tx } = program(prefix);
    const own = tx.reserveFunction("library:unit", "unit", toNumber, "program");
    tx.freezeReservations();
    tx.declareFunctionReference(own);
    expect(module.declaredFuncRefs).toHaveLength(2);
    expect(() => tx.declareFunctionReference(own)).toThrow("duplicate declarative function reference");
  });
});

describe("what a library lacks or holds differently", () => {
  it("refuses a missing resource of the runtime by its key", () => {
    expect(() => program().tx.reserveFunction("two", "two", toNumber)).toThrow("image lacks two");
    expect(() => program().tx.reserveType("two", pair("two"))).toThrow("image lacks two");
    expect(() => program().tx.reserveGlobal("two", "two", F64, true)).toThrow("image lacks two");
    expect(() => program().tx.reserveFunctionImport("two", "env", "two", toNumber)).toThrow("image lacks two");
    expect(() => program().tx.reserveMemory("two", { min: 1 })).toThrow("image lacks two");
    expect(() => program().tx.reserveString("two", "text")).toThrow("image lacks two");
    expect(() =>
      program().tx.reserveTag("two", { params: [], results: [] }, { kind: "import", module: "env", name: "two" }),
    ).toThrow("image lacks two");
  });

  it("refuses another descriptor under the same key", () => {
    const other = "image holds another";
    expect(() => program().tx.reserveType("pair", pair("pair", { kind: "i32" }))).toThrow(`${other} pair`);
    expect(() => program().tx.reserveFunction("one", "one", { params: [F64], results: [] })).toThrow(`${other} one`);
    expect(() => program().tx.reserveGlobal("count", "count", F64, false)).toThrow(`${other} count`);
    expect(() => program().tx.reserveGlobal("one", "one", F64, false)).toThrow(`${other} one`);
    expect(() =>
      program().tx.reserveTag("thrown", { params: [], results: [] }, { kind: "defined", name: "thrown" }),
    ).toThrow(`${other} thrown`);
  });

  it.each([
    [
      "function",
      (tx: PhysicalModuleReservations, s: ReturnType<typeof reserveShared>) =>
        tx.fillFunction(s.one, { locals: [{ name: "a", type: F64 }], body: constant(2) }),
      "one",
    ],
    [
      "owned function",
      (tx: PhysicalModuleReservations, s: ReturnType<typeof reserveShared>) =>
        tx.fillOwnedFunction(s.one, { locals: [], body: constant(1) }),
      "one",
    ],
    [
      "global",
      (tx: PhysicalModuleReservations, s: ReturnType<typeof reserveShared>) => tx.fillGlobal(s.count, constant(-0)),
      "count",
    ],
  ])("refuses another body of a %s", (_, fill, key) => {
    const { tx } = program();
    const shared = reserveShared(tx, "");
    tx.freezeReservations();
    expect(() => fill(tx, shared)).toThrow(`image holds another body of ${key}`);
    expect(tx.state).toBe("failed");
  });

  it("refuses a held body that refers to the program", () => {
    const { tx } = program();
    const shared = reserveShared(tx, "");
    const own = tx.reserveFunction("program:unit", "main", toNumber, "program");
    tx.freezeReservations();
    const body: Instr[] = [{ op: "call", funcIdx: own.handle }];
    expect(() => tx.fillFunction(shared.one, { locals: [{ name: "a", type: F64 }], body })).toThrow(
      "image holds another body of one",
    );
  });

  // (#9234) Without the self-checks a program keeps no copy of what the library carries. The refusals stay.
  it("compares and fills once also without the self-checks", () => {
    setPreparedValidation(false);
    try {
      const { module, tx } = program();
      const shared = reserveShared(tx, "");
      tx.freezeReservations();
      fillShared(tx, shared);
      expect(module.functions[0]!.body).toEqual(constant(1));
      expect(() => tx.fillGlobal(shared.count, constant(0))).toThrow("duplicate global fill count");
      const fills = [
        (tx, s) => tx.fillFunction(s.one, { locals: [{ name: "a", type: F64 }], body: constant(2) }),
        (tx, s) => tx.fillOwnedFunction(s.one, { locals: [], body: constant(1) }),
        (tx, s) => tx.fillGlobal(s.count, constant(-0)),
      ] satisfies ((tx: PhysicalModuleReservations, s: ReturnType<typeof reserveShared>) => void)[];
      for (const fill of fills) {
        const other = program().tx;
        const held = reserveShared(other, "");
        other.freezeReservations();
        expect(() => fill(other, held)).toThrow("image holds another body of");
        expect(other.state).toBe("failed");
      }
      const again = program().tx;
      const { one } = reserveShared(again, "");
      again.freezeReservations();
      const once = () => again.fillFunction(one, { locals: [{ name: "a", type: F64 }], body: constant(1) });
      once();
      expect(once).toThrow("duplicate function fill one");
    } finally {
      setPreparedValidation(true);
    }
  });

  it("reserves and fills each held resource once", () => {
    const twice = program().tx;
    reserveShared(twice, "");
    expect(() => twice.reserveFunction("one", "one", toNumber)).toThrow("duplicate resource key one");
    const { tx } = program();
    const shared = reserveShared(tx, "");
    tx.freezeReservations();
    fillShared(tx, shared);
    expect(() => tx.fillGlobal(shared.count, constant(0))).toThrow("duplicate global fill count");
    const again = program().tx;
    const { one } = reserveShared(again, "");
    again.freezeReservations();
    const fill = () => again.fillFunction(one, { locals: [{ name: "a", type: F64 }], body: constant(1) });
    fill();
    expect(fill).toThrow("duplicate function fill one");
  });

  it("still misses a body of the program", () => {
    const { tx } = program();
    tx.reserveFunction("program:unit", "main", toNumber, "program");
    tx.freezeReservations();
    expect(() => tx.seal()).toThrow("missing function fill program:unit");
  });
});

describe("what a library cannot be", () => {
  it.each([
    ["memories", (tx: PhysicalModuleReservations) => void tx.reserveMemory("memory", { min: 1 }), "memories"],
    ["strings", (tx: PhysicalModuleReservations) => void tx.reserveString("text", "text"), "stringPool"],
  ])("refuses %s", (_, reserve, population) => {
    const withResource = (tx: PhysicalModuleReservations) => {
      reserve(tx);
      return () => {};
    };
    expect(() => library(withResource)).toThrow(`a library cannot hold ${population}`);
  });

  it("refuses exports and a start function", () => {
    const start = (publish: (tx: PhysicalModuleReservations, fn: never) => void) =>
      library((tx) => {
        const fn = tx.reserveFunction("init", "init", { params: [], results: [] });
        return () => {
          tx.fillFunction(fn, { locals: [], body: [] });
          publish(tx, fn as never);
        };
      });
    expect(() => start((tx, fn) => tx.defineStart(fn))).toThrow("a library cannot hold a start function");
    expect(() => start((tx, fn) => tx.defineExport("export", "init", fn))).toThrow("a library cannot hold exports");
  });

  it("is taken from a finished module only", () => {
    expect(() => new PhysicalModuleReservations(createEmptyModule()).prefix()).toThrow("prefix requested in reserving");
  });

  it("is not on top of another library", () => {
    const { tx } = program();
    tx.freezeReservations();
    tx.seal();
    expect(() => tx.prefix()).toThrow("a library cannot be on top of a library");
  });
});
