// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8493) The scans over character sequences: one character at a time on WasmGC, 16 bytes at a time in linear memory.
// Both give what JavaScript gives.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { equal, search } from "../src/runtime/wasmgc/values/sequence-scans.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  type Backend,
  type Exports,
  I32,
  constant,
  instantiate,
  lower,
  nullable,
  outcome,
  run,
} from "./helpers/neutral-programs.js";

const get = (index: number): NeutralInstr => ({ op: "local.get", index });

type Locals = Record<string, number>;
/** A variable per name, the first of them behind `parameters` parameters. */
const variables = (names: string, parameters: number): Locals =>
  Object.fromEntries(names.split(" ").map((name, index) => [name, parameters + index]));

/** Two sequences of characters, `a` and `b`, and the scans over them. */
const program = (backend: Backend): Exports => run(backend, scans);
function scans(tx: PhysicalModuleReservations): void {
  const element: ValType = { kind: "i16" };
  const array = { kind: "array", name: "characters", role: "string-data", element, mutable: true } as const;
  const type = tx.reserveType("characters", array).typeIndex;
  const sequence = nullable(type);
  const [a, b] = [0, 1].map((index): NeutralInstr => ({ op: "global.get", index })) as [NeutralInstr, NeutralInstr];
  const create = (index: number): NeutralInstr[] => [
    get(0),
    { op: "sequence.new_default", type },
    { op: "global.set", index },
  ];
  const write = (target: NeutralInstr): NeutralInstr[] => [target, get(0), get(1), { op: "sequence.set", type }];
  const equalLocals = variables("a aStart b bStart count at", 3);
  const searchLocals = variables("a aStart b bStart length place last first at", 5);
  const bodies: [name: string, parameters: number, body: NeutralInstr[], result?: ValType, locals?: Locals][] = [
    ["newA", 1, create(0)],
    ["newB", 1, create(1)],
    ["setA", 2, write(a)],
    ["setB", 2, write(b)],
    // It stays in a global, or its memory would be given back.
    ["skip", 1, create(2)],
    [
      "equal",
      3,
      [a, get(0), b, get(1), get(2), equal(type, equalLocals as Parameters<typeof equal>[1])],
      I32,
      equalLocals,
    ],
    [
      "search",
      5,
      [a, get(0), b, get(1), get(2), get(3), get(4), search(type, searchLocals as Parameters<typeof search>[1])],
      I32,
      searchLocals,
    ],
  ];
  const globals = ["a", "b", "skipped"].map((name) => tx.reserveGlobal(name, name, sequence, true));
  const functions = bodies.map(([name, parameters, , result]) =>
    tx.reserveFunction(name, name, { params: Array<ValType>(parameters).fill(I32), results: result ? [result] : [] }),
  );
  tx.freezeReservations();
  for (const global of globals) tx.fillGlobal(global, [{ op: "object.null", type }]);
  bodies.forEach(([name, , body, , locals = {}], index) => {
    const declared = Object.keys(locals).map((local) => ({
      name: local,
      type: /^[ab]$/.test(local) ? sequence : I32,
    }));
    tx.fillFunction(functions[index]!, { locals: declared, body });
    tx.defineExport(`export:${name}`, name, functions[index]!);
  });
}

/** A repeatable stream of numbers below `limit`. */
function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % limit;
  };
}

/** Letters that share a byte or a sign with another one, among them half of a surrogate pair and the largest. */
const LETTERS = [0x61, 0x161, 0x6100, 0xd800, 0xffff, 0x8061];

function fill(exports: Exports, name: "A" | "B", text: string): void {
  exports[`new${name}`]!(text.length);
  for (let index = 0; index < text.length; index++) exports[`set${name}`]!(index, text.charCodeAt(index));
}
/** `letters` of them, from the one at `first` on: few letters match often. */
const text = (next: (limit: number) => number, length: number, letters: number, first = 0): string =>
  String.fromCharCode(...Array.from({ length }, () => LETTERS[(first + next(letters)) % LETTERS.length]!));

describe.each(BACKENDS)("#8493 scans on %s", (backend) => {
  it("tells ranges of up to 33 characters apart by each character, from any start", () => {
    const exports = program(backend);
    const base = text(random(1), 60, LETTERS.length);
    fill(exports, "A", base);
    fill(exports, "B", "??" + base);
    const wrong: unknown[] = [];
    for (let start = 0; start <= 8; start++)
      for (let count = 0; count <= 33; count++) {
        if (exports.equal!(start, start + 2, count) !== 1) wrong.push({ start, count });
        // The characters right before and behind the range do not count.
        for (let at = -1; at <= count; at++) {
          exports.setB!(start + 2 + at, base.charCodeAt(start + at) ^ (at % 2 ? 1 : 0x8000));
          const expected = at < 0 || at === count ? 1 : 0;
          if (exports.equal!(start, start + 2, count) !== expected) wrong.push({ start, count, at });
          exports.setB!(start + 2 + at, start + at < 0 ? 0x3f : base.charCodeAt(start + at));
        }
      }
    expect(wrong).toEqual([]);
  });

  it("finds what indexOf finds, with needles that almost stand in many places", () => {
    const next = random(2);
    const wrong: unknown[] = [];
    const exports = program(backend);
    for (let round = 0; round < 4000; round++) {
      const [letters, first] = [1 + next(3), next(LETTERS.length)];
      const [aStart, bStart] = [next(9), next(9)];
      const haystack = text(next, next(round % 10 ? 34 : 200), letters, first);
      const needle = next(3)
        ? text(next, 1 + next(6), letters, first)
        : haystack.slice(next(haystack.length + 1)).slice(0, 1 + next(33)) || "a";
      fill(exports, "A", text(next, aStart, 3) + haystack);
      fill(exports, "B", text(next, bStart, 3) + needle);
      const from = next(haystack.length + 1);
      // Half of the searches end early, so what stands behind the last place must not count.
      const last = haystack.length - needle.length - next(2) * next(20);
      const found = exports.search!(aStart, bStart, needle.length, from, last);
      const place = haystack.indexOf(needle, from);
      const expected = place <= last ? place : -1;
      if (found !== expected) wrong.push({ haystack, needle, from, last, found, expected });
    }
    expect(wrong).toEqual([]);
  });

  it("traps where a search reads an element outside its sequence, and on null", () => {
    const exports = program(backend);
    expect(outcome(() => exports.search!(0, 0, 1, 0, 0))).toBe("trap");
    fill(exports, "A", "a".repeat(40));
    expect(outcome(() => exports.search!(0, 0, 1, 0, 0))).toBe("trap");
    fill(exports, "B", "a".repeat(40));
    exports.setB!(0, 0x62);
    for (const [aStart, bStart, length, last] of [
      [0, 0, 1, 40],
      [33, 0, 1, 8],
      [0, 40, 1, 3],
      [0, -1, 1, 3],
    ])
      expect(
        outcome(() => exports.search!(aStart!, bStart!, length!, 0, last!)),
        `${aStart} ${bStart}`,
      ).toBe("trap");
  });
});

describe("#8493 the code of a scan", () => {
  const instructions = (fn: { body: Instr[] }): Instr[] => {
    const all: Instr[] = [];
    walkInstructions(fn.body, (instr) => void all.push(instr));
    return all;
  };
  it("looks at 16 bytes at a time in linear memory", () => {
    const { functions } = lower("linear", scans);
    const reached = (name: string): Set<string> => {
      const names = new Set([name]);
      for (const reachedName of names)
        for (const instr of instructions(functions.find((fn) => fn.name === reachedName)!))
          if (instr.op === "call") names.add(functions[instr.funcIdx as number]!.name);
      return new Set(
        [...names].flatMap((of) => instructions(functions.find((fn) => fn.name === of)!)).map(({ op }) => op),
      );
    };
    expect(reached("equal")).toContain("v128.xor");
    // Two comparisons, of the first and of the last character.
    expect(reached("search")).toContain("v128.and");
  });
  /** A function that compares two arrays of characters which are no string data. */
  const comparesArrays = (tx: PhysicalModuleReservations): void => {
    const element: ValType = { kind: "i16" };
    const type = tx.reserveType("characters", {
      kind: "array",
      name: "characters",
      element,
      mutable: true,
    }).typeIndex;
    const signature = { params: [nullable(type), I32, nullable(type), I32, I32], results: [I32] };
    const same = tx.reserveFunction("same", "same", signature);
    tx.freezeReservations();
    const [a, aStart, b, bStart, count, at] = [0, 1, 2, 3, 4, 5];
    const body = [a, aStart, b, bStart, count].map(get).concat(equal(type, { a, aStart, b, bStart, count, at }));
    tx.fillFunction(same, { locals: [{ name: "at", type: I32 }], body });
  };
  it("does not read in front of a sequence without a header", () => {
    expect(() => lower("linear", comparesArrays)).toThrow("no scan of a sequence without a header");
  });
  it("leaves operands on WasmGC in the variables they come from", () => {
    const { functions } = lower("wasmgc", comparesArrays);
    const body = functions.find(({ name }) => name === "same")!.body;
    expect(body.slice(0, 2)).toEqual([
      { op: "i32.const", value: 0 },
      { op: "local.set", index: 5 },
    ]);
  });
});

describe("#8493 a sequence that ends with the last byte of memory", () => {
  /** How many characters fit into the memory a program starts with. */
  const free = (() => {
    const fits = (length: number): boolean => {
      const exports = program("linear");
      const { buffer } = exports.memory as unknown as WebAssembly.Memory;
      exports.skip!(length);
      return buffer.byteLength !== 0;
    };
    let length = 1 << 15;
    while (!fits(length)) length -= 4;
    return length;
  })();

  const lengths = [4, 8, 12, 16, 20, 40];
  it.each(lengths.flatMap((length) => [`${length} A`, `${length} B`]))("%s", (which) => {
    const [length, atEnd] = [parseInt(which), which.slice(-1) as "A" | "B"];
    const exports = program("linear");
    const base = text(random(3), length, 3);
    fill(exports, atEnd === "A" ? "B" : "A", base);
    // Three blocks take what one block of `free` characters takes; the headers of one are as long as twelve characters.
    exports.skip!(free - 2 * length - 2 * 12);
    fill(exports, atEnd, base);
    const { buffer } = exports.memory as unknown as WebAssembly.Memory;
    const last = new DataView(buffer).getUint16(buffer.byteLength - 2, true);
    expect(last).toBe(base.charCodeAt(length - 1));
    for (let start = 0; start < length; start++) {
      expect(exports.equal!(start, start, length - start)).toBe(1);
      const needle = base.slice(start);
      expect(exports.search!(0, start, needle.length, 0, length - needle.length)).toBe(base.indexOf(needle));
    }
  });
});

/** Strings of every form: written out, cut out of another one, joined from two, and with characters above 255. */
const STRINGS = `
  const random = { state: 1 };
  function next(limit) { random.state = (random.state * 16807) % 2147483647; return (random.state >> 8) % limit; }
  const pieces = ["a", "b", "aab", "\\u0161", "\\ud83d\\ude00", "\\ud83d", "abab", ",", "aaaaaaaaaaaaaaaaaaaaaaaa"];
  function make(limit) {
    let text = "";
    const count = next(limit);
    for (let i = 0; i < count; i++) text = next(4) ? text + pieces[next(3)] : pieces[next(9)] + text;
    return next(2) ? text.substring(next(5)) : text;
  }
`;
/** Each gives a number that depends on where the strings agree. */
const METHODS: Record<string, string> = {
  sameString: `const a = make(6), b = next(2) ? make(6) : (a + "x").substring(0, a.length);
    return (a === b ? 1 : 0) + (a !== b ? 2 : 0);`,
  indexOfAndIncludes: `const a = make(12), b = make(4), i = next(40) - 3;
    return a.indexOf(b, i) * 2 + (a.includes(b, i) ? 1 : 0);`,
  startsAndEndsWith: `const a = make(12), i = next(12), b = next(2) ? make(4) : a.substring(i, i + next(30));
    return (a.startsWith(b, i) ? 1 : 0) + (a.endsWith(b) ? 2 : 0) + (a.endsWith(b, i + b.length) ? 4 : 0);`,
  lastIndexOf: `const a = make(12), b = make(4); return a.lastIndexOf(b, next(40) - 3) * 100 + a.lastIndexOf(b);`,
  split: `const parts = (make(12) + "," + make(4)).split(next(2) ? "," : make(3));
    return parts.length * 1000 + parts[parts.length - 1].length;`,
  replace: `const a = make(12).replace(make(3), "-+-"); return a.indexOf("-+-") * 1000 + a.length;`,
};

describe("#8493 string methods", () => {
  const names = Object.keys(METHODS);
  const functions = Object.entries(METHODS).map(
    ([name, body]) => `function ${name}(seed) { random.state = seed; ${body} }`,
  );
  const source = [STRINGS, ...functions].join("\n");
  const expected = new Function(`${source} return { ${names.join(", ")} };`)() as Exports;

  it.each(["standalone", "linear"] as const)(
    "give what JavaScript gives, compiled for %s",
    { timeout: 120_000 },
    async (target) => {
      const program = typedEntryProgram(
        `${source}\nexport { ${names.join(", ")} };`,
        names.map((name) => ({ name, arity: 1 })),
      );
      const built = await compilePreparedBenchmark(program, { target });
      if (!built.ok) throw new Error(built.error);
      const actual = instantiate(built.binary);
      const wrong: unknown[] = [];
      for (const name of names)
        for (let seed = 1; seed <= 3000; seed++) {
          const [result, wanted] = [actual[name]!(seed), expected[name]!(seed)];
          if (result !== wanted) wrong.push({ name, seed, result, wanted });
        }
      expect(wrong).toEqual([]);
    },
  );
});

describe("#8493 after wasm-opt", () => {
  it("string equality still calls the comparison of bytes, so V8 can inline it", { timeout: 120_000 }, async () => {
    const source = `export function same(n) { return ("a" + n === "a1" ? 1 : 0); }`;
    const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "same", arity: 1 }]), {
      target: "linear",
    });
    if (!built.ok) throw new Error(built.error);
    const { binary, optimized } = await optimizeBinaryAsync(built.binary, { level: 3, preserveNames: true });
    if (!optimized) return; // no wasm-opt in this environment
    expect(instantiate(binary).same!(1)).toBe(1);
    expect(Buffer.from(binary).includes("__same_bytes")).toBe(true);
  });
});
