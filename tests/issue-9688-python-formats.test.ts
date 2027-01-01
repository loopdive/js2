// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9688) Values in a format. `formats.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    'print(f"{1!a}")': /the conversion '!a' is not supported/,
    'print("{0.x}".format(1))': /the field '\{0\.x\}' is not supported/,
    'print("{} {}".format(1))': /format\(\) has no argument for the field '\{\}'/,
    'print("{} {0}".format(1))': /'\{\}' beside '\{0\}' is not supported/,
    'print("{:{:{}}}".format(1, 5, 5))': /a format inside of the format of a format is not supported/,
    'def f(x: tuple[int, int] | None) -> str:\n    return "%s" % x\nprint(f((1, 2)))':
      /a value that can be a tuple or another one is not supported/,
    'print("%s %s" % 1)': /'%' needs one value for each conversion/,
    'print("%(a)s" % 1)': /the conversion '%\(' is not supported/,
    'print("%.3d" % 1)': /a precision for '%d' is not supported/,
    'x = "%s"\nprint(x % 1)': /'%' between str and int is not supported/,
    'print(round("a"))': /round takes a number and an int/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it("formats a value that only the run of an evaluated program knows", async () => {
  const text = `import torch
t = torch.ones(3) * 1.255
for i in range(2):
    print(f"{t[i].item():.2f} {i:03d}", "loss %.4f %d %s" % (t[0].item(), i, i))`;
  const { output, error } = await runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined));
  expect(error).toBeUndefined();
  expect(output).toBe("1.25 000 loss 1.2550 0 0\n1.25 001 loss 1.2550 1 1\n");
});

it.each(["wasmgc", "linear"] as const)("reports what ends a program with a format on %s", async (backend) => {
  const reports: Record<string, string> = {
    'print(f"{1.5:d}")': "ValueError: Unknown format code 'd' for object of type 'float'",
    'print("%d" % "a")': "TypeError: %d format: a real number is required, not str",
    'print(f"{[1]:>5}")': "TypeError: unsupported format string passed to list.__format__",
    "print(round(1e999))": "OverflowError: cannot convert float infinity to integer",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});
