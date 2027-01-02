// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10849) The memory of a program that addresses it itself is there where something uses it: the program's own code,
 * or code that is joined to the module later. `tests/issue-9561-rust-frontend.test.ts` holds the first for a library
 * in Rust.
 */
import { describe, expect, it } from "vitest";
import { compileSourceProgram, type OwnMemory, type SourceBackend } from "../src/compiler/source-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

const PAGE = 65536;
const memories = (text: string, backend: SourceBackend, memory?: OwnMemory) =>
  compileSourceProgram(pythonProgram(text, "main.py").input, "main.py", backend, memory).memories;

describe.each(["wasmgc", "linear"] as const)(
  "#10849 the memory of a program that addresses it itself, on %s",
  (backend) => {
    /** Neither backend needs a memory for it. */
    const calculates = "x = 1 + 2\n";

    it("is not there where nothing uses it", () => {
      expect(memories(calculates, backend, { size: 2 * PAGE })).toEqual([]);
    });

    it("is there for code that is joined later", () => {
      expect(memories(calculates, backend, { size: 2 * PAGE, forJoinedCode: true })).toEqual([{ min: 2 }]);
    });
  },
);

describe("#10849 the objects of the linear backend", () => {
  it("lie behind the part of the joined code", () => {
    const prints = "print(1 + 2)\n";
    const [alone] = memories(prints, "linear");
    const [behind] = memories(prints, "linear", { size: 2 * PAGE, forJoinedCode: true });
    expect(behind!.min).toBeGreaterThanOrEqual(alone!.min + 2);
  });
});
