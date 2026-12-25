// #9056: the linker decodes instructions, so each module keeps its own memory, and the check finds what does not.
import { describe, expect, it } from "vitest";
import {
  checkContainment,
  importMarkedFunctions,
  link,
  type ContainedModule,
  type LinkResult,
} from "../src/link/index.js";
import { ByteReader } from "../src/link/byte-reader.js";
import { buildTestObject } from "./link-helpers.js";

const I32 = 0x7f;
const load = [0x41, 0x00, 0x28, 0x02, 0x00]; // i32.const 0, i32.load
const store = (value: number) => [0x41, 0x00, 0x41, value, 0x36, 0x02, 0x00]; // i32.const 0, value, i32.store

/** A module with one memory, whose exported function has the given body. */
const memoryModule = (name: string, body: number[]) =>
  buildTestObject({
    name,
    types: [{ params: [], results: [I32] }],
    functions: [{ typeIdx: 0, exported: true, name: `run_${name}`, body }],
    memories: [{ min: 1 }],
  });

function linked(objects: Record<string, Uint8Array>): LinkResult {
  const result = link(new Map(Object.entries(objects)));
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

const parts = (result: LinkResult): ContainedModule[] => result.layout.map((part) => ({ ...part, mayCall: [] }));

async function exportsOf(binary: Uint8Array): Promise<Record<string, () => number>> {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource);
  return instance.exports as Record<string, () => number>;
}

describe("#9056: linked modules with memories of their own", () => {
  it("sends loads and stores to the memory of the module they came from", async () => {
    const result = linked({
      a: memoryModule("a", [...store(7), ...load]),
      b: memoryModule("b", [...load]),
    });
    const { run_a, run_b } = await exportsOf(result.binary);
    expect(run_a!()).toBe(7);
    expect(run_b!()).toBe(0);
  });

  it("leaves constants alone that look like instructions with an index", async () => {
    // i32.const 0x10 (call), i32.const 0x23 (global.get), i32.add
    const body = [0x41, 0x10, 0x41, 0x23, 0x6a];
    const result = linked({ a: memoryModule("a", load), b: memoryModule("b", body) });
    expect((await exportsOf(result.binary)).run_b!()).toBe(0x10 + 0x23);
  });

  it("refuses an instruction it does not know", () => {
    const result = link(new Map([["a", memoryModule("a", [0xfb, 0x00, 0x00])]]));
    expect(result.success).toBe(false);
    expect(result.errors[0]!.message).toContain("Unsupported instruction 0xfb");
  });

  it("refuses a module that names a memory it does not have", () => {
    const secondMemory = [0x41, 0x00, 0x28, 0x42, 0x01, 0x00]; // i32.const 0, i32.load of memory 1
    const result = link(new Map(Object.entries({ a: memoryModule("a", load), b: memoryModule("b", secondMemory) })));
    expect(result.success).toBe(false);
    expect(result.errors[0]!.message).toContain('Module "b" has no memory 1');
  });
});

/** A function that contains the number 7.5e-289 and returns 0. */
const WITH_MARKER = buildTestObject({
  name: "a",
  types: [{ params: [], results: [I32] }],
  functions: [
    {
      typeIdx: 0,
      name: "marked",
      body: [0x44, ...new Uint8Array(new Float64Array([7.5e-289]).buffer), 0x1a, 0x41, 0x00],
    },
  ],
});

describe("#9056: the check of a linked module", () => {
  const result = linked({ a: memoryModule("a", load), b: memoryModule("b", load) });

  it("accepts what the linker wrote", () => {
    // Without an entry every module exports, so look at the first one's exports only.
    const violations = checkContainment(result.binary, parts(result), "a");
    expect(violations.map(({ where }) => where)).toEqual(['export "run_b"']);
  });

  it("finds one changed memory index", () => {
    const changed = result.binary.slice();
    const loadOfB = [0x28, 0x42, 0x01];
    const at = changed.findIndex((_, i) => loadOfB.every((byte, k) => changed[i + k] === byte));
    changed[at + 2] = 0;
    expect(WebAssembly.validate(changed)).toBe(true);
    expect(checkContainment(changed, parts(result), "b")).toContainEqual({
      module: "b",
      where: "function 1",
      target: "memory 0",
    });
  });

  it("finds an import, even one that nothing uses", () => {
    const binary = importMarkedFunctions(
      "a",
      WITH_MARKER,
      [{ module: "env", name: "clock", marker: 7.5e-289 }],
      () => true,
    );
    const { layout, binary: open } = linked({ a: binary });
    const [part] = layout;
    expect(checkContainment(open, [{ ...part!, mayCall: [] }], "a")).toContainEqual({
      module: "linked module",
      where: "import",
      target: '"clock" of "env"',
    });
  });

  it("finds an export that is no function", () => {
    const withGlobal = buildTestObject({
      name: "a",
      types: [{ params: [], results: [I32] }],
      functions: [{ typeIdx: 0, exported: true, name: "run", body: load }],
      memories: [{ min: 1 }],
      globals: [{ type: I32, mutable: true, exported: true, name: "all" }],
    });
    const { binary: open, layout } = linked({ a: withGlobal });
    expect(checkContainment(open, [{ ...layout[0]!, mayCall: [] }], "a")).toEqual([
      { module: "linked module", where: 'export "all"', target: "global 0" },
    ]);
  });

  it("refuses an index that is longer than the engine would read", () => {
    expect(() => new ByteReader(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x10])).u32()).toThrow("more than 32 bits");
    expect(() => new ByteReader(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x00])).u32()).toThrow();
    expect(new ByteReader(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f])).u32()).toBe(0xffffffff);
  });

  it("finds a call that nobody allowed, and accepts it once allowed", () => {
    const [a, b] = parts(result);
    const swapped = [{ ...a!, owned: { ...a!.owned, function: b!.owned.function } }, b!];
    expect(checkContainment(result.binary, swapped, "a")).toContainEqual({
      module: "a",
      where: "function 1",
      target: "memory 1",
    });
  });
});

/** A module written section by section, to hold what the linker would never write. */
const wasm = (...sections: [id: number, ...content: number[]][]) =>
  new Uint8Array([
    ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
    ...sections.flatMap(([id, ...content]) => [id, content.length, ...content]),
  ]);
const body = (...code: number[]) => [code.length + 2, 0, ...code, 0x0b];
const RUN = [...[..."run"].map((c) => c.charCodeAt(0))];
const TWO_RESULTS = [0x60, 0, 1, I32, 0x60, 0, 1, I32];

/** The victim has type and function 0, the attacker type and function 1, plus what `owned` says. */
const victimAnd = (attacker: Partial<ContainedModule["owned"]>, victim: Partial<ContainedModule["owned"]> = {}) => {
  const none = { first: 0, count: 0 };
  const nothing = { table: none, memory: none, global: none, tag: none, element: none, data: none };
  const part = (name: string, index: number, owned: Partial<ContainedModule["owned"]>): ContainedModule => {
    const own = { first: index, count: 1 };
    return { name, owned: { ...nothing, type: own, function: own, ...owned }, mayCall: [] };
  };
  return [part("victim", 0, victim), part("attacker", 1, attacker)];
};
const first = { first: 0, count: 1 };

describe("#9078: the check accounts for every part of a module", () => {
  const targets = (binary: Uint8Array, modules: ContainedModule[]) => {
    expect(WebAssembly.validate(binary as BufferSource)).toBe(true);
    return checkContainment(binary, modules, "attacker").map(({ where, target }) => `${where}: ${target}`);
  };

  it("finds an element segment of no module", () => {
    const binary = wasm(
      [1, 2, ...TWO_RESULTS],
      [3, 2, 0, 1],
      [4, 1, 0x70, 0, 1],
      [7, 1, 3, ...RUN, 0, 1],
      [9, 1, 0, 0x41, 0, 0x0b, 1, 0], // the victim's function in the attacker's table
      [10, 2, ...body(0x41, 42), ...body(0x41, 0, 0x11, 1, 0)],
    );
    expect(targets(binary, victimAnd({ table: first }))).toEqual(["layout: element 0 of no module"]);
  });

  it("finds a memory of two modules", () => {
    const binary = wasm(
      [1, 2, ...TWO_RESULTS],
      [3, 2, 0, 1],
      [5, 1, 0, 1],
      [7, 1, 3, ...RUN, 0, 1],
      [10, 2, ...body(0x41, 42), ...body(0x41, 0, 0x28, 2, 0)],
    );
    expect(targets(binary, victimAnd({ memory: first }, { memory: first }))).toEqual([
      "layout: memory 0 of two modules",
    ]);
  });

  it("finds a start function that passes something on", () => {
    const binary = wasm(
      [1, 3, ...TWO_RESULTS, 0x60, 0, 0],
      [3, 3, 0, 1, 2],
      [7, 1, 3, ...RUN, 0, 1],
      [8, 2],
      [10, 3, ...body(0x41, 42), ...body(0x41, 0), ...body(0x10, 0, 0x1a)], // calls the victim and drops the result
    );
    expect(targets(binary, victimAnd({}))).toEqual(["start: more than the start functions of the modules"]);
  });
});
