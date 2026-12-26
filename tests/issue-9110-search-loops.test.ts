// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9110: on linear memory, a loop that looks for the place of a key in an `Int32Array` compares 16 elements at once. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { searchLoopOf } from "../src/ir/analysis/search-loops.js";
import { asValueId, irVal, type IrInstr, type IrInstrWhileLoop, type IrValueId } from "../src/ir/nodes.js";
import type { OrderRelation } from "../src/shared/contracts/number-comparisons.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { I32, constant, nullable, run } from "./helpers/neutral-programs.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** Each search starts at `i`, goes to about `n` and compares with `key`; `base` is a multiple of 5. */
const FUNCTION = (search: string): string =>
  `function find(from, to, value, start) { let i = from | 0; const n = to | 0; const key = value | 0; const base = start | 0; ${search} return i; }`;

const MODULE = `const DATA = new Int32Array(100); const SHORT = new Int32Array(16); const TINY = new Int32Array(15);
const WORDS = new Uint32Array(100); const BYTES = new Uint8Array(100); const OTHER = new Int32Array(100);
let limit = 0;
function next(x) { return (Math.imul(x, 1103515245) + 12345) & 2147483647; }
function fill(seed, usual, rare) {
  let x = seed | 0;
  for (let i = 0; i < 100; i++) {
    x = next(x);
    const value = (x >> 8) % rare === 0 ? ((x >> 16) % 7) - 3 : usual;
    DATA[i] = value; WORDS[i] = value; BYTES[i] = value; OTHER[i] = value + (i & 1);
    if (i < 16) SHORT[i] = value;
    if (i < 15) TINY[i] = value;
  }
  limit = seed * 9;
  return 0;
}
`;

const UP: Record<string, string> = {
  "<": "while (i < n && DATA[i] < key) i++;",
  "<=": "while (i < n && DATA[i] <= key) i++;",
  ">": "while (i < n && DATA[i] > key) i++;",
  ">=": "while (i < n && DATA[i] >= key) i++;",
  "the key on the left": "while (i < n && key > DATA[i]) i++;",
  "the last place included": "while (i <= n && i < 120 && DATA[i] < key) i++;",
  "the bound on the left": "while (n > i && DATA[i] < key) i++;",
  "the bound behind the comparison": "while (i < 120 && DATA[i] < key && i < n) i++;",
  "a sum as the bound": "while (i + 3 < n && i < 120 && DATA[i] < key) i++;",
  "a fraction as the bound": "const half = n / 2; while (i < half && i < 120 && DATA[i] < key) i++;",
  "a fraction as the bound, included": "const half = n / 2; while (i <= half && i < 120 && DATA[i] < key) i++;",
  "a bound just above an integer": "const end = n / 9 + 0.1 - 0.1; while (i < end && i < 120 && DATA[i] < key) i++;",
  "a tiny bound": "const end = n * 1e-17; while (i < end && i < 120 && DATA[i] < key) i++;",
  "a tiny bound, included": "const end = n * 1e-17; while (i <= end && i < 120 && DATA[i] < key) i++;",
  "a bound past int32": "const end = n * 1e12; while (i < end && i < 120 && DATA[i] < key) i++;",
  "a counter past int32":
    "const end = DATA[(base + 1) & 63] * 15 + n; let j = DATA[base & 63] * 15 + i; while (j < end && DATA[j] < key) j++; i = (j - i) | 0;",
  "a node that starts past int32, and ends at a bound of 64 bits":
    "const first = (DATA[base] | 0) * 15; while (i < 90 && first + i < n && DATA[first + i] < key) i++;",
  "a counter that starts again at the other end of int32":
    "i = (i + 2147483640) | 0; while (DATA[(i - 2147483640) | 0] < key) i = (i + 1) | 0;",
  "an index that a uint32 holds": "i = (i + 2147483600) | 0; while (DATA[2147483647 - i] < key) i = (i + 1) | 0;",
  "a bound that may be missing": "const end = DATA[n + 60]; while (i < end && i < 120 && DATA[i] < key) i++;",
  "a node of an index": "while (i < n && DATA[base * 15 + i] < key) i++;",
  "an index that may leave int32": "while (i < n && DATA[base * 1000000 + i] < key) i++;",
  "an index that goes down": "while (i < n && DATA[n - i] < key) i++;",
  "a for loop": "for (; i < n && DATA[i] < key; i++) {}",
  "a condition that stays": "while (base > 0 && i < n && DATA[i] < key) i++;",
  "as many elements as one step takes": "while (i < n && SHORT[i] < key) i++;",
  "words that are small": "if (i >= 0) while (i < n && i < 100 && (WORDS[i] | 0) < key) i++;",
  "a node and a number of elements from buffers":
    "const node = DATA[base] | 0; const count = SHORT[base]; while (i < count && key > DATA[node * 15 + i]) i++;",
  "a key from the buffer": "const pivot = DATA[base] | 0; while (i < n && DATA[i] <= pivot) i++;",
};

const DOWN: Record<string, string> = {
  "down to zero": "while (i >= 0 && DATA[i] > key) i--;",
  "down to zero, mirrored": "while (0 <= i && key < DATA[i]) i--;",
  "down to a bound": "while (i > n && DATA[i] <= key) i--;",
  "down to a tiny bound": "const end = n * 1e-17; while (i > end && i > -9 && DATA[i + 9] < key) i--;",
  "down to a tiny bound, included": "const end = n * 1e-17; while (i >= end && i > -9 && DATA[i + 9] < key) i--;",
  "down to a fraction": "const half = n / 2; while (i > half && i > -9 && DATA[i + 9] < key) i--;",
  "down in a node": "while (i >= 0 && DATA[base * 15 + i] >= key) i--;",
  "down, and up in the buffer": "while (i >= 0 && DATA[60 - i] < key) i--;",
};

/** Searches that go on one by one. */
const ONE_BY_ONE: Record<string, string> = {
  "a constant": "while (i < n && DATA[i] < 40) i++;",
  "a constant with a name": "const forty = 40; while (i < n && DATA[i] < forty) i++;",
  equality: "while (i < n && DATA[i] === key) i++;",
  bytes: "while (i < n && BYTES[i] < key) i++;",
  "fewer elements than one step takes": "while (i < n && TINY[i] < key) i++;",
  "a step of two": "while (i < n && DATA[i] < key) i += 2;",
  "every other element": "while (i < n && DATA[i + i] < key) i++;",
  "a sum of the element": "while (i < n && DATA[i] + 1 < key) i++;",
  "two arrays": "while (i < n && DATA[i] < OTHER[i]) i++;",
  "two comparisons": "while (i < n && DATA[i] < key && OTHER[i] < key) i++;",
  "two comparisons of one element": "i = i & 31; while (i < n && i < 90 && DATA[i] < key && DATA[i] >= base) i++;",
  "either of two conditions": "while (i < n && (DATA[i] < key || i === base)) i++;",
  "another index that has to be in the buffer": "while (i < n && DATA[i] < key && OTHER[i + 5] >= -2147483648) i++;",
  "an index that has to be in a shorter one too": "while (i < n && DATA[i] < key && SHORT[i] >= -2147483648) i++;",
  "a bound that moves too": "while (i < n - i && DATA[i] < key) i++;",
  "an index of 64 bits, where the counter starts again at the other end of int32":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; for (; DATA[first + i] < key; i = (i + 1) | 0) {}",
  "an index of 64 bits, where the bound lies past int32":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; const end = DATA[base] * 15 + 3000000000; while (i < end && DATA[first + i] < key) i = (i + 1) | 0;",
  "an index of 64 bits, where the bound lies past int32 on one of two ways":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; const end = base > 5 ? 3000000000 : key; while (i < end && DATA[first + i] < key) i = (i + 1) | 0;",
  "an index of 64 bits, where the bound lies past int32 on the other of two ways":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; const end = base > 5 ? key : 3000000000; while (i < end && DATA[first + i] < key) i = (i + 1) | 0;",
  "an index of 64 bits, where the bound lies below int32 on one of two ways":
    "i = (i - 2147483640) | 0; const first = n + 2147483640; const end = base > 5 ? -3000000000 : key; while (i > end && DATA[first + i] < key) i = (i - 1) | 0;",
  "an index of 64 bits, where a number below the counter is what has a bound":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; const end = base > 5 ? 2147483647 : key; while (i - 5 < end && DATA[first + i] < key) i = (i + 1) | 0;",
  "an index of 64 bits, where the bound is minus a number":
    "i = (i + 2147483640) | 0; const first = n - 2147483640; const end = -(key * -1e9); while (i < end && DATA[first + i] < key) i = (i + 1) | 0;",
  "an index of 64 bits, where a sum starts again at the other end of int32":
    "while (i < n && DATA[((i + 2147483640) | 0) - 2147483640] < key) i++;",
  "a start that each step adds one to":
    "const first = i; while (i < n && i < first + 1 && DATA[i] < key) i = first + 1;",
  "a test without a sign, of another length": "while ((i >>> 0) < 60 && i < n && DATA[i] < key) i++;",
  "an index of 64 bits, where a sum that needs its sign starts again at the other end of int32":
    "while (i < n && DATA[((i + 2147483640) | 0) - 2147483600] < key) i = (i + 1) | 0;",
  "a condition that counts": "while (i < n && DATA[i] < key && (limit = limit + 1) > 0) i++; i = (i + limit) | 0;",
  "a comparison that has to fail": "i = i & 31; while (i < n && i < 90 && !(DATA[i] < key)) i++;",
  "a test behind the body": "do i++; while (i < n && DATA[i] < key);",
  "an element that is stored": "while (i < n && DATA[i] < key) { DATA[i + 1] = i; i++; }",
  "a variable that changes": "let last = 0; while (i < n && DATA[i] < key) { last = i; i++; } i = i + last;",
};

const SEARCHES = { ...UP, ...DOWN, ...ONE_BY_ONE };

/** Both calls get numbers from the array: a call with constants alone may be computed while compiling (#9585). */
const irOf = (search: string, backend: "wasmgc" | "linear"): string =>
  annotateIr(
    "main.js",
    `${MODULE}${FUNCTION(search)}\nexport function run() { fill(3, 5, 9); return find(DATA[1], DATA[2], DATA[3], DATA[4]) + find(DATA[5] * 12, 130, 4, 50); }`,
    backend,
  );

describe("#9110 compares many elements at once", () => {
  it.each(Object.entries({ ...UP, ...DOWN }))("for %s", (_, search) => {
    expect(irOf(search, "linear")).toContain("buffer.matches");
  });
  it.each(Object.entries(ONE_BY_ONE))("but not for %s", (_, search) => {
    expect(irOf(search, "linear")).not.toContain("buffer.matches");
  });
  it("nor on WasmGC, whose vectors hold no elements of an array", () => {
    expect(irOf(UP["<"]!, "wasmgc")).not.toContain("buffer.matches");
  });
});

it("#9110 leaves an index alone that has to lie in a shorter buffer too", () => {
  const buffer = { id: "data", name: "DATA", element: "int32", length: 100 } as const;
  /** `while (c < lengths[0] && … && DATA[c] < key) c++`, where each part reads the one `c`. */
  const searches = (...lengths: readonly number[]): boolean => {
    const defs = new Map<IrValueId, IrInstr>();
    const define = (instr: object): IrValueId => {
      const result = asValueId(defs.size);
      defs.set(result, { ...instr, result, resultType: irVal(I32) } as IrInstr);
      return result;
    };
    const constantOf = (value: number) => define({ kind: "const", value: { kind: "i32", value } });
    const compare = (op: string, lhs: IrValueId, rhs: IrValueId) => define({ kind: "binary", op, lhs, rhs });
    const read = () => define({ kind: "slot.read", slotIndex: 0 });
    const next = define({ kind: "binary", op: "i32.add", lhs: read(), rhs: constantOf(1) });
    const body = [...defs.values(), { kind: "slot.write", slotIndex: 0, value: next, result: null, resultType: null }];
    const before = defs.size;
    const index = read();
    const element = define({ kind: "buffer.get", buffer, index });
    const condValue = lengths.reduce(
      (thenValue, length) => {
        const cond = compare("i32.lt_u", index, constantOf(length));
        return define({ kind: "if", cond, then: [], thenValue, else: [], elseValue: cond });
      },
      compare("i32.lt_s", element, asValueId(1000)),
    );
    const cond = [...defs.values()].slice(before);
    const loop = { kind: "while.loop", cond, condValue, body, result: null, resultType: null } as IrInstrWhileLoop;
    return searchLoopOf(loop, defs) !== undefined;
  };
  expect(searches(100)).toBe(true);
  expect(searches(100, 16)).toBe(false);
});

/** Every start and end, with the elements that fail at many places. */
const besideOthers = (search: string, k: number): string =>
  `${FUNCTION(search).replace("find", `find${k}`)}
function all${k}() {
  let h = 0;
  for (let seed = 1; seed < 9; seed++) {
    fill(seed, seed * 3, seed < 7 ? seed * 5 + 1 : 1000);
    for (let from = 0; from < 100; from += 3) {
      for (let to = 0; to < 5; to++) {
        const key = seed * 3 + (to % 3) - 1;
        h = (Math.imul(h, 31) + find${k}(from - 2, from + to * 9 - 6, key, (to % 3) * 5)) | 0;
      }
    }
    // Every element passes, so only the ends of the buffer and the bounds end the search.
    for (let from = 0; from < 100; from += 3)
      h = (Math.imul(h, 31) + find${k}(from, 130, 2147483647, 0) + find${k}(from, -30, -2147483648, 0)) | 0;
  }
  return h;
}
export function p${k}() { return all${k}(); }
`;

it.each(["standalone", "linear"] as const)("#9110 finds the place that the JS engine finds, on %s", async (target) => {
  const names = Object.keys(SEARCHES);
  const source = MODULE + Object.values(SEARCHES).map(besideOthers).join("");
  const entries = names.map((_, k) => `p${k}`);
  const { values } = await runAll(source, entries, target);
  const byName = (answers: readonly number[]) => Object.fromEntries(names.map((name, k) => [name, answers[k]]));
  expect(byName(values)).toEqual(byName(entries.map((entry) => expected(source, entry))));
});

const RELATIONS: Record<OrderRelation, (a: number, b: number) => boolean> = {
  lt: (a, b) => a < b,
  le: (a, b) => a <= b,
  gt: (a, b) => a > b,
  ge: (a, b) => a >= b,
};
const LENGTH = 40;

/** One sequence, and a function for each relation that counts from a place on. */
function counts(tx: PhysicalModuleReservations): void {
  const array = { kind: "array", name: "numbers", element: I32, mutable: true } as const;
  const type = tx.reserveType("numbers", array).typeIndex;
  const [first, second]: NeutralInstr[] = [0, 1].map((index) => ({ op: "local.get", index }));
  const sequence: NeutralInstr = { op: "global.get", index: 0 };
  const bodies: Record<string, NeutralInstr[]> = {
    create: [constant(LENGTH), { op: "sequence.new_default", type }, { op: "global.set", index: 0 }],
    set: [sequence, first!, second!, { op: "sequence.set", type }],
  };
  for (const relation of Object.keys(RELATIONS) as OrderRelation[])
    for (const direction of [1, -1] as const)
      bodies[`${relation}${direction}`] = [
        sequence,
        first!,
        second!,
        { op: "sequence.matches", relation, direction, type },
      ];
  const global = tx.reserveGlobal("sequence", "sequence", nullable(type), true);
  const functions = Object.entries(bodies).map(([name, body]) => {
    const results = body.at(-1)!.op === "sequence.matches" ? [I32] : [];
    return {
      name,
      body,
      handle: tx.reserveFunction(name, name, { params: name === "create" ? [] : [I32, I32], results }),
    };
  });
  tx.freezeReservations();
  tx.fillGlobal(global, [{ op: "object.null", type }]);
  for (const { name, body, handle } of functions) {
    tx.fillFunction(handle, { locals: [], body });
    tx.defineExport(`export:${name}`, name, handle);
  }
}

describe("#9110 counts the elements in turn that pass", () => {
  const wasm = run("linear", counts);
  wasm.create!();
  it.each(Object.entries(RELATIONS))("%s", (relation, holds) => {
    const wrong: unknown[] = [];
    const extremes = [-2147483648, -1, 0, 5, 2147483647];
    for (const key of extremes)
      for (const usual of extremes)
        for (const other of extremes)
          for (let failing = 0; failing <= 16; failing++)
            for (const direction of [1, -1]) {
              const start = direction === 1 ? 7 : 30;
              const elements = Array.from({ length: LENGTH }, (_, index) =>
                index === start + direction * failing ? other : usual,
              );
              elements.forEach((element, index) => wasm.set!(index, element));
              let count = 0;
              while (count < 16 && holds(elements[start + direction * count]!, key)) count++;
              const answer = wasm[`${relation}${direction}`]!(start, key);
              if (answer !== count) wrong.push({ key, usual, other, failing, direction, answer, count });
            }
    expect(wrong).toEqual([]);
  });
});
