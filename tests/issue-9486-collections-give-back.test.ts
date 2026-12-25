// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9486) A Map or a Set whose entries come and go takes memory for those it has, and an iteration in progress stays at
// its place when the entries move together.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import { type Exports, instantiate } from "./helpers/neutral-programs.js";

const TARGETS = ["standalone", "linear"] as const;

/** `run` of the program, on the target and in JavaScript. */
async function both(source: string, target: (typeof TARGETS)[number]): Promise<[Exports["run"], Exports["run"]]> {
  const program = typedEntryProgram(`${source}\nexport { run };`, [{ name: "run", arity: 1 }]);
  const built = await compilePreparedBenchmark(program, { target });
  if (!built.ok) throw new Error(built.error);
  const exports = instantiate(built.binary) as Exports;
  return [exports.run, new Function(`${source} return run;`)() as Exports["run"]];
}

describe.each(TARGETS)("#9486 collections on %s", (target) => {
  /** Every step adds, removes or clears, or moves one of 12 iterators on. The answer depends on all they pass. */
  it.each(["Map", "Set"])("a %s and 12 iterations of it agree with JavaScript", { timeout: 60_000 }, async (name) => {
    const add = name === "Map" ? "all.set(key, n)" : "all.add(key)";
    const [actual, expected] = await both(
      `
      function run(seed) {
        const all = new ${name}(), iterators = [];
        let state = seed, total = 0;
        const next = (limit) => (state = (state * 48271) % 2147483647) % limit;
        const note = (value) => { total = (total * 31 + value) % 1000003; };
        const read = (iterator) => {
          const { done, value } = iterator.next();
          note(done ? 7 : typeof value === "string" ? value.length : value);
          return done;
        };
        for (let i = 0; i < 12; i++) iterators.push(all.values());
        for (let n = 0; n < 4000; n++) {
          const range = n % 1000 < 500 ? 300 : 40, key = n % 3 ? next(range) : "k" + next(range);
          const what = next(20);
          if (what < 9) ${add};
          else if (what < 16) note(all.delete(key) ? 1 : 2);
          else if (what < 19) { const i = next(12); if (read(iterators[i])) iterators[i] = all.values(); }
          else if (next(60) === 0) all.clear();
          else if (next(10) === 0) {
            let visited = 0;
            all.forEach((value, key) => {
              visited++;
              note(typeof key === "string" ? key.length : key);
              if (visited < 200 && visited % 3 === 0) { all.delete(key); all.${name === "Map" ? "set(n * 1000 + visited, 1)" : "add(n * 1000 + visited)"}; }
              if (visited > 400) all.clear();
            });
          }
          note(all.size);
        }
        for (const iterator of iterators) while (!read(iterator));
        return total;
      }`,
      target,
    );
    for (let seed = 1; seed <= 25; seed++) expect([seed, actual!(seed)]).toEqual([seed, expected!(seed)]);
  });
});

describe("#9486 a Map of 100 entries whose entries come and go", () => {
  it.each([
    ["the oldest goes", "all.delete(i - 100);"],
    ["one stays for ever", "if (i > 100) all.delete(i - 100);"],
    ["all go at once", "if (i % 100 === 99) all.clear();"],
  ])("does not grow when %s", async (_, remove) => {
    const source = `
      const all = new Map();
      function run(n) { for (let i = 0; i < n; i++) { all.set(i, i); ${remove} } return all.size; }`;
    const { run, memory } = await compiledForLinearMemory(`${source}\nexport { run };`, ["run"]);
    const n = 3_000_000;
    expect(run!(n)).toBe((new Function(`${source} return run;`)() as Exports["run"])!(n));
    // Vectors and hash tables from before are garbage. Without moving entries it is 220 MB.
    expect(memory.buffer.byteLength).toBeLessThan(160 * 2 ** 20);
  });
});
