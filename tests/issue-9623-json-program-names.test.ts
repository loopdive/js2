// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9623) JSON.parse makes its objects with the strings by which the program reads them. */
import { describe, expect, it } from "vitest";
import { programNames } from "../src/runtime/wasmgc/values/json-parse-key.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const names = Array.from({ length: 150 }, (_, i) => `name${i}`);
const place = (name: string) => nativeStringLiteralHash(name) & 63;

describe("the names a parse starts with", () => {
  it("stand where their hash puts them, the first one of a place first", () => {
    const init = programNames({ nativeStrTypeIdx: 1 }, 2, new Map(names.map((name, i) => [name, i])));
    expect(init).toHaveLength(65);
    expect(init.at(-1)).toEqual({ op: "sequence.new_fixed", type: 2, length: 64 });
    init.slice(0, 64).forEach((op, i) => {
      const first = names.findIndex((name) => place(name) === i);
      expect(op).toEqual(first < 0 ? { op: "object.null", type: 1 } : { op: "global.get", index: first });
    });
  });

  // Several of these names share a place, so a parse replaces names of the program by others and has them back later.
  const text = JSON.stringify([
    Object.fromEntries(names.map((name, i) => [name, i])),
    Object.fromEntries(names.map((name, i) => [`other${name}`, i])),
    Object.fromEntries(names.map((name, i) => [name, i * 2])),
  ]);
  const program = numberProgramSource([
    `const text = ${JSON.stringify(text)};`,
    `let sum = 0; for (let again = 0; again < 2; again++) { const [a, b, c] = JSON.parse(text); a.name1 += 7;
     sum += ${names.map((name, i) => `(a.${name} + 3 * c.${name}) * ${i + 1}`).join(" + ")};
     sum += Object.keys(a).length + (b.name1 === undefined ? 1 : 0) + b.othername9; } return sum;`,
  ]);
  it.each(["wasmgc", "linear"] as const)("read the right fields on %s", async (backend) => {
    expect((await buildNumberProgram(program, backend, false)).value).toBe(expectedNumber(program));
  });
});
