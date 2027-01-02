// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9715) `math`. `math-functions.py`, which `issue-9491-python-frontend.test.ts` runs, compares its values with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { pythonProgram } from "../packages/frontend-python/src/program.js";

it("refuses what math does not have here", () => {
  const refused: Record<string, RegExp> = {
    "import math\nprint(math.fma(1.0, 2.0, 3.0))": /math\.fma is not supported/,
    "import math\nprint(math._sin(1.0))": /math\._sin is not supported/,
    "import math\nprint(math.phi)": /math\.phi is not supported as a value/,
    "from math import phi": /math\.phi is not supported/,
    "from math import pi\npi = 3": /'pi' is defined twice/,
    "import math\nmath.sin()": /sin\(\) needs a value for 'x'/,
    "import math\nmath.sqrt(x=4.0)": /sqrt\(\) has no parameter 'x'/,
    "import math\nmath.gcd(b=1)": /gcd\(\) has no parameter 'b'/,
  };
  for (const [source, reason] of Object.entries(refused))
    expect(() => pythonProgram(source, "m.py"), source).toThrow(reason);
});

it.each(["wasmgc", "linear"] as const)("reports a value of another type on %s", async (backend) => {
  const reports: Record<string, string> = {
    'import math\nmath.sin("a")': "TypeError: must be real number, not str",
    "import math\nmath.log(2.0, None)": "TypeError: must be real number, not NoneType",
    "import math\nmath.sumprod([1, 2], [3])": "ValueError: Inputs are not the same length",
    "import math\nmath.factorial(2.5)": "TypeError: 'float' object cannot be interpreted as an integer",
    "import math\nmath.ldexp(1.0, 2.0)": "TypeError: Expected an int as second argument to ldexp.",
    "import math\nmath.floor(1e300)": "OverflowError: an int beyond 2**53 - 1 is not supported",
  };
  for (const [source, error] of Object.entries(reports))
    expect(await runPython(compilePython(source, { backend })), source).toMatchObject({ error });
});

/** The distance of `value`, from 1 to 4, from the cube root of `cube` in units of its last digit. */
function errorOfCubeRoot(cube: number, value: number): number {
  const scale = 2n ** 52n;
  const rest = BigInt(value * 2 ** 52) ** 3n - BigInt(cube) * scale ** 3n;
  const digit = 2 ** (Math.floor(Math.log2(value)) - 52);
  return Math.abs(Number(rest) / Number(scale) ** 3 / (3 * value * value) / digit);
}

it("gives the cube root next to the true one", async () => {
  const cubes = Array.from({ length: 60 }, (_, index) => index + 2);
  const source = `import math\nfor x in range(2, 62):\n    print(math.cbrt(x))`;
  const { output } = await runPython(compilePython(source, { backend: "wasmgc" }));
  const roots = output.trim().split("\n").map(Number);
  for (const [index, cube] of cubes.entries())
    expect(errorOfCubeRoot(cube, roots[index]!), `${cube}`).toBeLessThanOrEqual(0.5);
});
