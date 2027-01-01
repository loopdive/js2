// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10800: a struct that the console prints can hold typed arrays that are memory of numbers, and prints as in Node. */
import { format } from "node:util";
import { expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { checkArrays } from "./helpers/array-claims.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { structsIn } from "./helpers/sealed-programs.js";

const SOURCE = `class A { constructor(array, size) { this.array = array; this.size = size; } get(i) { return this.array[i * this.size]; } }
     class G { constructor(position, index) { this.position = position; this.index = index; this.bytes = new Uint8Array(3); this.none = new Float32Array(0); } sum() { return this.position.get(1) + this.index.get(1) + this.bytes[1]; } }
     const list = []; for (let i = 0; i < 4; i++) list.push(i * 1.1, -i);
     const a = new G(new A(new Float32Array(list), 2), new A(new Uint16Array([1, 65537, 3]), 1)), b = new G(a.index, new A(new Int32Array(200), 2));
     b.bytes[1] = 300; console.log(a.sum() + b.sum()); console.log(a); console.log("b", b, [a.position]); console.log("%s", b);`;

it("prints typed arrays of several kinds inside of structs", { timeout: 240_000 }, async () => {
  const lines: string[] = [];
  new Function("console", SOURCE)({ log: (...args: unknown[]) => lines.push(`${format(...args)}\n`) });
  const { result, names } = await structsIn(() =>
    compilePreparedBenchmark({ files: { "main.mjs": SOURCE }, entry: "main.mjs" }, { target: "standalone" }),
  );
  if (!result.ok) throw new Error(result.error);
  expect(printedBy(result.binary)).toBe(lines.join(""));
  expect(names).toEqual(["A", "G"]);
  const { accesses, wrong } = checkArrays(SOURCE);
  expect({ accesses, wrong }).toEqual({ accesses: [3, 3], wrong: [] });
});
