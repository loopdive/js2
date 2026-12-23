// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8536) Whatever happens to an array, a program answers what JavaScript answers, however the elements are stored.
import { beforeAll, describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { RANDOM_PROGRAMS } from "./helpers/array-actions.js";
import { CASE_PROGRAMS, WAYS } from "./helpers/array-cases.js";
import {
  answer,
  type ArrayProgram,
  arrayProgram,
  randomCalls,
  randomNumbers,
  smallestDifference,
} from "./helpers/array-program.js";
import { BACKENDS, instantiate } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const COMPILE_LIMIT = 600_000;
const SEED = Number(process.env.ARRAY_SEED ?? 1);

// The programs are large, and the compiler's checks of itself, which other tests cover, take as long as the compile.
setPreparedValidation(false);

describe.each(["standalone", "linear"] as const)("#8536 arrays compiled for %s", (target) => {
  describe.each(Object.entries(CASE_PROGRAMS))("%s", (_, { source, names }) => {
    let program: ArrayProgram;
    beforeAll(async () => {
      program = await arrayProgram(source, ["run"], target);
    }, COMPILE_LIMIT);
    it.each(names.map((name, n) => [name, n] as const))("%s", (_name, n) => {
      for (let m = 0; m < WAYS; m++) {
        const call = { name: "run", n, m };
        const compiled = program.compiled();
        const actual = answer(compiled, call);
        expect(actual, `way ${m} ${program.unsupported(compiled)}`).toBe(answer(program.expected(), call));
      }
    });
  });

  it.each(Object.entries(RANDOM_PROGRAMS))(
    "random calls on %s",
    async (_, { source, names }) => {
      const program = await arrayProgram(source, names, target);
      const next = randomNumbers(SEED);
      for (let round = 0; round < 40; round++) {
        const difference = smallestDifference(program, randomCalls(next, names, 80));
        if (difference)
          expect(difference.actual, `${difference.unsupported} after ${difference.calls}`).toBe(difference.wanted);
      }
    },
    COMPILE_LIMIT,
  );

  it("gives a long array room for what it holds", async () => {
    const source = `export function run() { let sum = 0; for (let i = 0; i < 10000; i++) {
      const a = new Array(100000); a[5] = i; sum = sum + a[5]; } return sum; }`;
    const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), { target });
    if (!built.ok) throw new Error(built.error);
    // With room for all of their elements they need 8 GB, more than a linear memory has.
    expect(instantiate(built.binary).run!()).toBe(49_995_000);
  });
});

// A program with private elements gives every object one more field, in front of the array's own.
it(
  "an array that has private elements",
  () =>
    printsAsNode(
      `function Base(o) { return o; }
class Marked extends Base { #x = 1; #y = "y"; static read(o) { return o.#x + o.#y; } static add(o) { o.#x = o.#x + 1; } static has(o) { return #x in o; } }
const a = [1, 2, 3], plain = [4];
new Marked(a);
a.push(4); Marked.add(a); a[4] = 5;
console.log(a.length, a.pop(), a.shift(), a.join(), Marked.read(a), Marked.has(a), Marked.has(plain));
a[9] = 9; delete a[0]; Marked.add(a);
console.log(a.length, 0 in a, a[1], a[9], Marked.read(a), Object.keys(a).join());
const many = [];
for (let i = 0; i < 40; i++) many.push(new Marked([i]));
let sum = 0;
for (const each of many) { Marked.add(each); each.push(1); sum += each[0] + each.length; }
console.log(sum, Marked.read(many[39]), plain.concat(many[3]).join());`,
      BACKENDS,
    ),
  COMPILE_LIMIT,
);
