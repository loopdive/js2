// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513) Linear memory gives back what a call allocated, and nothing that is still reachable.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { constant, type Exports, I32, INPUT, instantiate, nullable, run } from "./helpers/neutral-programs.js";

/** Boxes with a number, a list of boxes, and an export for each way a new box can outlive the call that makes it. */
function program(tx: PhysicalModuleReservations): void {
  const any: ValType = { kind: "anyref" };
  const fields = [
    { name: "value", type: I32, mutable: true },
    { name: "next", type: any, mutable: true },
  ];
  const box = tx.reserveType("box", { kind: "struct", name: "box", superTypeIdx: -1, fields }).typeIndex;
  const sequence = (name: string, element: ValType): number =>
    tx.reserveType(name, { kind: "array", name, element, mutable: true }).typeIndex;
  const boxes = sequence("boxes", nullable(box));
  const numbers = sequence("numbers", I32);
  const held = [box, boxes].map((type, index) =>
    tx.reserveGlobal(`held${index}`, `held${index}`, nullable(type), true),
  );
  const [first, list]: NeutralInstr[] = [0, 1].map((index) => ({ op: "global.get", index }));
  const setGlobal = (index: number): NeutralInstr => ({ op: "global.set", index });
  const created: NeutralInstr[] = [INPUT, { op: "object.null" }, { op: "record.new", type: box }];
  const newList: NeutralInstr[] = [...created, { op: "sequence.new_fixed", type: boxes, length: 1 }];
  const numberIn = (reference: NeutralInstr[]): NeutralInstr[] => [
    ...reference,
    { op: "record.get", type: box, field: 0 },
  ];
  tx.reserveTag("tag", { params: [I32], results: [] }, { kind: "defined", name: "tag" });
  const bodies: [name: string, body: NeutralInstr[], result?: ValType][] = [
    ["start", [...created, setGlobal(0), ...newList, setGlobal(1)]],
    // As many numbers as the input says, none of them zero.
    ["spend", [constant(-1), INPUT, { op: "sequence.new", type: numbers }, { op: "drop" }]],
    [
      "fresh",
      [INPUT, { op: "sequence.new_default", type: numbers }, constant(5), { op: "sequence.get", type: numbers }],
      I32,
    ],
    ["global", [...created, setGlobal(0)]],
    ["field", [first!, ...created, { op: "record.set", type: box, field: 1 }]],
    ["element", [list!, constant(0), ...created, { op: "sequence.set", type: boxes }]],
    ["filled", [list!, constant(0), ...created, constant(1), { op: "sequence.fill", type: boxes }]],
    [
      "copied",
      [list!, constant(0), ...newList, constant(0), constant(1), { op: "sequence.copy", to: boxes, from: boxes }],
    ],
    ["result", created, nullable(box)],
    ["thrown", [...created, setGlobal(0), constant(1), { op: "throw", tagIdx: 0 }]],
    ["readFirst", numberIn([first!]), I32],
    ["readNext", numberIn([first!, { op: "record.get", type: box, field: 1 }, { op: "object.as", type: box }]), I32],
    ["readList", numberIn([list!, constant(0), { op: "sequence.get", type: boxes }]), I32],
    ["read", numberIn([INPUT]), I32],
  ];
  const functions = bodies.map(([name, , result]) =>
    tx.reserveFunction(name, name, {
      params: [name === "read" ? nullable(box) : I32],
      results: result ? [result] : [],
    }),
  );
  tx.freezeReservations();
  held.forEach((global, index) => tx.fillGlobal(global, [{ op: "object.null", type: [box, boxes][index]! }]));
  bodies.forEach(([name, body], index) => {
    tx.fillFunction(functions[index]!, { locals: [], body });
    tx.defineExport(`export ${name}`, name, functions[index]!);
  });
}
const start = (): Exports & { memory: WebAssembly.Memory } => {
  const exports = run("linear", program);
  exports.start!(1);
  return exports as Exports & { memory: WebAssembly.Memory };
};

describe("#8513 the memory of a call", () => {
  it("is given back, also after a call whose memory had to stay", () => {
    const { spend, global, memory } = start();
    spend!(100_000);
    const size = memory.buffer.byteLength;
    for (let i = 0; i < 1000; i++) {
      if (i % 100 === 0) global!(i);
      spend!(100_000);
    }
    expect(memory.buffer.byteLength).toBe(size);
  });

  it("is zero when it is handed out again", () => {
    const { spend, fresh } = start();
    spend!(1000);
    expect(fresh!(10)).toBe(0);
  });

  it.each([
    ["global", "readFirst"],
    ["field", "readNext"],
    ["element", "readList"],
    ["filled", "readList"],
    ["copied", "readList"],
    ["thrown", "readFirst"],
  ])("stays when the call ends with something new in a %s", (write, read) => {
    const exports = start();
    if (write === "thrown") expect(() => exports.thrown!(7)).toThrow(WebAssembly.Exception);
    else exports[write]!(7);
    exports.spend!(1000);
    expect(exports[read]!()).toBe(7);
  });

  it("stays when the call returns something new", () => {
    const { result, spend, read } = start();
    const address = result!(7) as number;
    spend!(1000);
    expect(read!(address)).toBe(7);
  });
});

/** Every function but `spend` reads or changes what earlier calls left behind. */
const SOURCE = `
  const state = { text: "", last: { n: 0 }, next: letters() };
  const list = [{ n: 0, name: "" }], byKey = {};
  function Cell(n, next) { this.n = n; this.next = next; }
  let cell = new Cell(0, null), next = counter(0);
  function digits(n) { return "" + n; }
  function letters() { let held = "x"; return function () { held = held + "y"; return held.length; }; }
  function counter(n) { let held = [n]; return function () { held = [held[0] + 1]; return held[0]; }; }
  function push(n) { list.push({ n: n, name: "item" + digits(n) }); return list.length; }
  function join(n) { state.text = state.text + digits(n) + ","; return state.text.length; }
  function read(n) { return state.text.length ? state.text.charCodeAt(n % state.text.length) : -1; }
  function chain(n) { cell = new Cell(n, n % 5 ? cell : null); return n; }
  function key(n) { byKey["k" + digits(n % 40)] = [n, n + 0.5]; return n; }
  function start(n) { next = counter(n); return n; }
  function count(n) { return next(); }
  function restart(n) { state.next = letters(); return n; }
  function grow(n) { return state.next(); }
  function fail(n) { throw { n: n }; }
  function caught(n) { try { fail(n); } catch (error) { state.last = error; } return n; }
  function escape(n) { if (n % 2) { join(n); fail(n); } return n; }
  function spend(n) { let text = ""; const all = [0]; for (let i = 0; i < n; i++) { text = text + digits(i); all.push(i); } return text.length + all.length; }
  function digest(n) {
    let sum = state.last.n + state.text.length;
    for (let i = 0; i < list.length; i++) sum = (sum * 3) % 1000003 + list[i].n + list[i].name.length;
    for (let at = cell; at !== null; at = at.next) sum = (sum * 3) % 1000003 + at.n;
    for (let i = 0; i < 40; i++) { const pair = byKey["k" + digits(i)]; if (pair !== undefined) sum = sum + pair[0] * pair[1]; }
    return sum;
  }`;
const NAMES = "push join read chain key start count restart grow caught escape spend digest".split(" ");

describe("#8513 random calls agree with JavaScript", () => {
  it.each(["standalone", "linear"] as const)("compiled for %s", async (target) => {
    const program = typedEntryProgram(
      `${SOURCE}\nexport { ${NAMES.join(", ")} };`,
      NAMES.map((name) => ({ name, arity: 1 })),
    );
    const built = await compilePreparedBenchmark(program, { target });
    if (!built.ok) throw new Error(built.error);
    let seed = 1;
    const next = (limit: number): number => (seed = (seed * 48271) % 0x7fffffff) % limit;
    const call = (exports: Exports, name: string, n: number): unknown => {
      try {
        return exports[name]!(n);
      } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) throw error;
        return "throws";
      }
    };
    for (let round = 0; round < 20; round++) {
      const expected = new Function(`${SOURCE} return { ${NAMES.join(", ")} };`)() as Exports;
      const actual = instantiate(built.binary);
      for (let i = 0; i < 200; i++) {
        const [name, n] = [NAMES[next(NAMES.length)]!, next(200)];
        for (const [called, input] of [
          [name, n],
          ["digest", 0],
        ] as const)
          expect([round, i, called, input, call(actual, called, input)]).toEqual([
            round,
            i,
            called,
            input,
            call(expected, called, input),
          ]);
      }
    }
  });
});
