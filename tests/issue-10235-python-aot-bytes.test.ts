// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10235. In tests/fixtures/python, python3.14 -W ignore byte-literals.py > byte-literals.txt. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { IntegerLibrary, ObjectLibrary } from "../packages/frontend-python/src/objects/library.js";

const file = (path: string): Buffer => readFileSync(new URL(path, import.meta.url));
const objects = new ObjectLibrary(
  file("../third_party/cpython/objects.wasm"),
  new IntegerLibrary(file("../third_party/cpython/integers.wasm")),
);
const compile = (text: string) => compilePython(text, { backend: "wasmgc", objects });
const evaluated = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined);

describe.each([
  ["with CPython objects", compile],
  ["evaluated", evaluated],
] as const)("Python bytes %s", (_, build) => {
  it("matches CPython on escapes, defaults, slicing, iteration and keys", async () => {
    const { output, error } = await runPython(build(file("fixtures/python/byte-literals.py").toString()));
    expect(error).toBeUndefined();
    expect(output).toBe(file("fixtures/python/byte-literals.txt").toString());
  });

  it.each([
    ['b"x"[2]', "IndexError: index out of range"],
    ['256 in b"x"', "ValueError: byte must be in range(0, 256)"],
    ["bytes([256])", "ValueError: bytes must be in range(0, 256)"],
  ])("reports the CPython error for %s", async (expression, expected) => {
    const { error } = await runPython(build("print(" + expression + ")"));
    expect(error).toBe(expected);
  });

  it("preserves every byte even when the constructor is shadowed", async () => {
    const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
    const literal = hex.map((pair) => "\\x" + pair).join("");
    const { output, error } = await runPython(build('bytes = 10\nprint(bytes, b"' + literal + '".hex())'));
    expect(error).toBeUndefined();
    expect(output).toBe("10 " + hex.join("") + "\n");
  });
});

it("uses the linked CPython decoder for bytes at run time", async () => {
  const { output, error } = await runPython(
    compile('def decode(data):\n    return data.decode()\nprint(decode(b"\\xc3\\xa4"))'),
  );
  expect(error).toBeUndefined();
  expect(output).toBe("ä\n");
});

it.each([
  ['b"\0"', "null bytes"],
  ['b"ä"', "ASCII"],
  ['rb"ä"', "ASCII"],
  ['b"\\x1"', "escape"],
  ['b"a" "b"', "cannot mix"],
  ['"a" b"b"', "cannot mix"],
  ['b"a" f"{2}"', "cannot mix"],
  ['f"{2}" b"b"', "cannot mix"],
  ['bf"abc"', "invalid bytes literal prefix"],
  ['bu"abc"', "invalid bytes literal prefix"],
])("rejects invalid literal %s", (source, message) => {
  expect(() => compile("print(" + source + ")")).toThrow(message);
});

it.each(["linear", "wasmgc"] as const)("refuses runtime bytes without an object library on %s", (backend) => {
  expect(() => compilePython('print(b"abc")', { backend })).toThrow("bytes literals need CPython's objects");
});
