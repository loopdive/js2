// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { commandSources } from "../src/native/command-sources.js";
import type { TranslatedModule } from "../src/native/module-to-llvm.js";

function sources(value: number, split = true) {
  const program: TranslatedModule = {
    functions: [
      { head: "void @main()", body: "call void @use(ptr @local)" + (split ? " ".repeat(65_000) : "") },
      { head: "void @entry()", body: `call void @use(ptr @other)\nret i32 ${value}` },
    ],
    commandStart: 1,
    variables: ["local", "other", "wrapper", "folded", "data0"].map((name) => ({
      name: "@" + name,
      kind: "constant",
      type: "i32",
      value: name === "folded" ? String(value) : "3",
    })),
    start: ["call void @use(ptr @wrapper)"],
    frame: (lines) => lines.join("\n"),
  };
  return commandSources(program);
}

it("keeps a folded entry constant out of the main object while preserving every referenced definition", () => {
  const first = sources(7);
  const last = sources(8);
  expect(first["program.ll"]).toBe(last["program.ll"]);
  expect(first["entry.ll"]).not.toBe(last["entry.ll"]);
  expect(first["program.ll"]).not.toContain("@folded");
  for (const name of ["local", "other", "wrapper"]) expect(first["program.ll"]).toContain("@" + name + " = ");
  expect(first["data.ll"]).toContain("@data0 = ");
  expect(first["entry.ll"]).toContain("@other = ");
  expect(sources(7, false)["program.ll"]).toContain("@folded = ");
});

it("isolates edits in large LLVM inputs without changing unrelated objects", () => {
  function parts(value: number) {
    return commandSources({
      functions: Array.from({ length: 12 }, (_, i) => ({
        head: `i32 @f${i}()`,
        body: " ".repeat(90_000) + `ret i32 ${i === 2 ? value : i}`,
      })),
      variables: [],
      start: [],
      frame: (lines) => lines.join("\n"),
    });
  }
  const old = parts(1),
    next = parts(2);
  expect(Object.keys(next)).toEqual(Object.keys(old));
  expect(Object.keys(next).filter((file) => old[file] !== next[file])).toEqual(["code-1.ll"]);
  expect(next["program.ll"]).toContain("@f1()");
  expect(next["program.ll"]).not.toContain("@f2()");
  expect(next["code-1.ll"]).toContain("@f2()");
});

it("offers short helper cycles across the entry boundary without copying the entry or larger callees", () => {
  const helper = (name: string, text: string, length: number) => ({
    head: `void @${name}()`,
    body: (text + "\nret void").padEnd(length),
  });
  const result = commandSources({
    functions: [
      helper("prepare", "call void @other()", 3500),
      helper("other", "call void @prepare()\ncall void @large()\ncall void @use(ptr @data0)", 1800),
      helper("large", "call void @unrelated()", 3501),
      helper("unrelated", "", 65000),
      helper("entry", "call void @prepare()", 90),
    ],
    commandStart: 4,
    variables: [{ name: "@data0", kind: "constant", type: "i32", value: "7" }],
    start: ["call void @entry()"],
    frame: (lines) => lines.join("\n"),
  });
  const entry = result["entry.ll"]!;
  for (const name of ["prepare", "other"]) {
    expect(entry.split(`define available_externally hidden void @${name}()`)).toHaveLength(2);
    expect(result["program.ll"]).toContain(`define hidden void @${name}()`);
  }
  expect(entry).toContain("@data0 = external hidden constant i32");
  expect(entry).toContain("declare hidden void @large()");
  expect(entry).not.toContain("@unrelated");
  expect(result["program.ll"]).toContain("declare hidden void @entry()");
});
