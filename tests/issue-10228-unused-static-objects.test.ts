// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10228) On linear memory a module holds only the static objects that its code can reach.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary } from "../src/emit/binary.js";
import { unpacked } from "../src/emit/finished-module.js";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import { compiledForLinearMemory } from "./helpers/linear-memory.js";
import { I32, INPUT, instantiate, nullable, reserveBodies } from "./helpers/neutral-programs.js";

const MEGABYTE = 2 ** 20;

async function compile(source: string): Promise<Uint8Array> {
  const program = typedEntryProgram(source, [{ name: "run", arity: 1 }]);
  const built = await compilePreparedBenchmark(program, { target: "linear" });
  if (!built.ok) throw new Error(built.error);
  return built.binary;
}
const run = (binary: Uint8Array, n: number): unknown =>
  (new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports.run as (n: number) => unknown)(n);
/** Whether the module holds `text` with 16 bits per character, as strings lie in memory. */
const holds = (binary: Uint8Array, text: string): boolean => Buffer.from(binary).includes(Buffer.from(text, "utf16le"));

describe("#10228 static objects that no code reaches", () => {
  it.each([
    [
      "with top-level code",
      `const o = { first: 1 }; console.log("hello"); export function run(n) { return o.first + n; }`,
    ],
    [
      "without",
      `export function run(n) { const o = { first: 1 }; return Object.hasOwn(o, n > 1 ? "first" : "no") ? n + 1 : 0; }`,
    ],
  ])("aren't in a module %s", async (_, source) => {
    const binary = await compile(source);
    expect(run(binary, 2)).toBe(3);
    expect(holds(binary, "read only native builtin property")).toBe(false);
  });

  it("stay when a name that is built at run time can find them", async () => {
    const binary = await compile(
      `const names = ["max", "min"]; export function run(n) { return Math[names[n % 2] + ""](3, 7) + Object.keys({ a: 1 }).length; }`,
    );
    expect([0, 1].map((n) => run(binary, n))).toEqual([8, 4]);
  });

  it("aren't kept by a variable that no code reads after the start", async () => {
    const build = (items: number) =>
      compile(`let list = Array.from({ length: ${items} }, (_, i) => ({ i })); let n = list.length; list = [list];
        export function run() { return n; }`);
    const [few, many] = [await build(10), await build(5000)];
    expect(run(many, 0)).toBe(5000);
    expect(many.length - few.length).toBeLessThan(1000);
  });

  it("leave gaps that the collector passes", async () => {
    const program = await compiledForLinearMemory(
      `const kept = [{ text: "zero", next: null }];
      const words = { zero: "null", one: "eins" };
      export function add(n) { kept.push({ text: "item" + n, next: kept[kept.length - 1] }); return kept.length; }
      export function waste(n) { let last = null; for (let i = 0; i < n; i++) last = { i, last: null, text: "waste" + i }; return last.i; }
      export function check(n) {
        const item = kept[n];
        return item.text === "item" + n && item.next === kept[n - 1] && words[kept[0].text] === "null" ? 1 : 0;
      }`,
      ["add", "waste", "check"],
    );
    for (let n = 1; n <= 20; n++) {
      program.add!(n);
      program.waste!(100_000);
    }
    expect(Array.from({ length: 20 }, (_, n) => program.check!(n + 1))).toEqual(Array(20).fill(1));
    expect(program.memory.buffer.byteLength).toBeLessThan(64 * MEGABYTE);
  });

  it("leave the room for objects of a program that addresses its memory itself", () => {
    const module = createEmptyModule();
    const tx = new PhysicalModuleReservations(module, "neutral");
    const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
    tx.reserveMemory("own", { min: 1 });
    const kept = tx.reserveGlobal("kept", "kept", nullable(zeros), true);
    const fill = reserveBodies(tx, {
      hold: [
        ...[INPUT, { op: "sequence.new_default", type: zeros } as const, { op: "global.set", index: 0 } as const],
        ...[{ op: "global.get", index: 0 } as const, { op: "sequence.length" } as const],
      ],
    });
    tx.freezeReservations();
    tx.fillGlobal(kept, [{ op: "object.null", type: zeros }]);
    fill();
    tx.seal();
    const lowered = lowerToLinearMemory(neutralProgram(module), { start: () => undefined });
    expect(instantiate(emitBinary(unpacked(lowered))).hold!(100_000)).toBe(100_000);
  });
});
