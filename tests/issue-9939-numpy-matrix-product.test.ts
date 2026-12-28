// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9939) Matrix products in blocks: all remainders of the blocks, against the product of integers, which has none. */
import { expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

const SHAPES = `(1, 1, 1), (3, 5, 2), (4, 4, 4), (5, 7, 9), (4, 256, 8), (9, 257, 65), (6, 600, 131), (130, 3, 129),
  (2, 300, 64), (0, 3, 4), (3, 0, 5), (3, 4, 0)`;

it("multiplies matrices of all shapes", async () => {
  const text = `import numpy as np
rng = np.random.default_rng(5)
for m, n, p in (${SHAPES}):
    a, b = rng.integers(-99, 99, (m, n)), rng.integers(-99, 99, (n, p))
    print(((a * 1.0) @ (b * 1.0) == a @ b).all())
print(np.array([[1.0, np.inf], [np.nan, 2.0]]) @ np.eye(2), (np.ones((5, 5)) @ np.full((5, 5), 0.1))[4, 3])`;
  const { output } = await runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined));
  expect(output).toBe(`${"True\n".repeat(12)}[[nan inf]\n [nan nan]] 0.5\n`);
});
