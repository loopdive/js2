// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

for (const target of ["standalone", "linear"] as const) {
  it.each([true, false])(
    "links complex arithmetic on " + target + " with deferred init %s",
    async (deferTopLevelInit) => {
      const text = `from random import random, seed
seed(417)
x = random()
z = complex(x-x+3,4)
print(z*z,abs(z),z/1j)
`;
      const result = await compileMulti({ "main.py": text }, "main.py", { target, ir: true, deferTopLevelInit });
      expect(result.errors).toEqual([]);
      const lines: string[] = [];
      await instantiateStandalone(result, { onStdout: (line) => lines.push(line) });
      expect(lines).toEqual(["(-7+24j) 5.0 (4-3j)"]);
    },
    60000,
  );
}
