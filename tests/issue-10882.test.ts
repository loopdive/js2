// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// (#10882) A large program's bodies wait in columns for the others. What is read of them afterwards is what was written.
import { expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { type Instr, SOURCE_POS } from "../src/wasm/model/instructions.js";
import type { WasmFunction } from "../src/wasm/model/module-records.js";
import { lookAtBody, StoredBodies } from "../src/wasm/physical/stored-bodies.js";

const TOGETHER = 1024;
const bodyOf = (at: number): Instr[] => [
  { op: "i32.const", value: at },
  {
    op: "if",
    blockType: { kind: "empty" },
    then: [
      { op: "f64.const", value: -at / 2, [SOURCE_POS]: { sourceIdx: 0, line: at, column: 1 } as never },
      { op: "drop" },
    ],
    else: [],
  },
];
const fn = (at: number): WasmFunction => ({
  name: `f${at}`,
  typeIdx: 0,
  locals: [],
  body: bodyOf(at),
  exported: false,
});

it("gives a stored body back as it was written, once as objects and then the same ones", () => {
  const functions = Array.from({ length: TOGETHER }, (_, at) => fn(at));
  const written = functions.map(({ body }) => body);
  const bodies = new StoredBodies();
  functions.slice(1).forEach((each) => bodies.add(each));
  expect(functions[1]!.body).toBe(written[1]);
  bodies.add(functions[0]!);
  expect(lookAtBody(functions[1]!)).toEqual(bodyOf(1));
  expect(lookAtBody(functions[1]!)).not.toBe(lookAtBody(functions[1]!));
  for (const [at, { body }] of functions.entries()) expect(body).toEqual(bodyOf(at));
  expect(functions[1]!.body).not.toBe(written[1]);
  expect(functions[1]!.body).toBe(functions[1]!.body);
});

it("takes another body in the place of a stored one", () => {
  const functions = Array.from({ length: TOGETHER }, (_, at) => fn(at));
  const bodies = new StoredBodies();
  functions.forEach((each) => bodies.add(each));
  functions[3]!.body = [{ op: "unreachable" }];
  expect(lookAtBody(functions[3]!)).toEqual([{ op: "unreachable" }]);
  expect({ ...functions[3]! }.body).toEqual([{ op: "unreachable" }]);
});

it("compiles and runs a program whose bodies are stored", async () => {
  const count = TOGETHER + 8;
  const functions = Array.from({ length: count }, (_, at) => `function f${at}(n) { return n > ${at} ? "a" + n : n; }`);
  const calls = Array.from({ length: count }, (_, at) => `sum += f${at}(5).length ?? 1;`);
  const source = `${functions.join("\n")}\nexport function test() { let sum = 0; ${calls.join(" ")} return sum; }`;
  const add = vi.spyOn(StoredBodies.prototype, "add");
  const before = preparedValidationEnabled();
  try {
    setPreparedValidation(false);
    const options = { target: "standalone", prefer: "quick-build", fileName: "many.js", allowJs: true } as const;
    const { success, errors, binary } = await compile(source, options);
    expect(success, errors[0]?.message).toBe(true);
    expect(add.mock.calls.length).toBeGreaterThan(TOGETHER);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect((instance.exports.test as () => number)()).toBe(5 * 2 + count - 5);
  } finally {
    setPreparedValidation(before);
  }
});
