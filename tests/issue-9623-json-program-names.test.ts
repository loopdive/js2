// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9623) JSON.parse makes its objects with the strings by which the program reads them. */
import { describe, expect, it } from "vitest";
import { programNames } from "../src/runtime/wasmgc/values/json-names.js";
import { nativeStringLiteralHash } from "../src/shared/contracts/ordinary-record-layout.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const names = Array.from({ length: 150 }, (_, i) => `name${i}`);

describe("the names of the program that a parse finds", () => {
  it("stand from the place of their hash on, before the first empty place, beside their hashes", () => {
    const table = programNames(
      { nativeStrTypeIdx: 1 },
      { names: 2, hashes: 3 },
      names.map((name, i) => [name, i]),
    );
    const size = 512;
    expect(table.names.at(-1)).toEqual({ op: "sequence.new_fixed", type: 2, length: size });
    expect(table.hashes.at(-1)).toEqual({ op: "sequence.new_fixed", type: 3, length: size });
    names.forEach((name, i) => {
      const hash = nativeStringLiteralHash(name);
      let place = hash & (size - 1);
      for (; !(table.names[place]!.op === "global.get" && table.names[place]!.index === i); place = (place + 1) % size)
        expect(table.hashes[place]).not.toEqual({ op: "i32.const", value: 0 });
      expect(table.hashes[place]).toEqual({ op: "i32.const", value: hash });
    });
    expect(table.names.filter(({ op }) => op === "object.null")).toHaveLength(size - names.length);
  });

  // More names than a parse keeps, so some are found in the program's table again and again.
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
