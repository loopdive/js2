// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10075) Python code that throws brings no code for JavaScript's objects, unless the program looks at an error. */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { readThrownValue } from "../src/runtime/thrown-value.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const PYTHON = `def mean(values: list[float]) -> float:
    if len(values) == 0:
        raise ValueError("no values")
    return sum(values) / len(values)

def mean_below(count: int) -> float:
    return mean([float(i) for i in range(count)])

def half(count: int) -> float:
    return count / 2
`;

/** The most bytes that the calls of both functions may take: they take about 5,000 and 15,000. */
const LIMITS = { standalone: 7_000, linear: 20_000 };

describe.each(["standalone", "linear"] as const)("a small Python module on %s", (target) => {
  async function instantiate(main: string, python = PYTHON) {
    const files = { "main.ts": main, "program.py": python };
    const { binary, errors } = await compileMulti(files, "main.ts", { target, ir: true, optimize: 3 });
    expect(errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    return { size: binary.length, exports: instance.exports as Record<string, any> };
  }

  function thrownBy(exports: Record<string, any>, run: () => unknown): Error {
    try {
      run();
    } catch (error) {
      return readThrownValue((error as any).getArg(exports.__exn_tag, 0), exports) as Error;
    }
    throw new Error("nothing was thrown");
  }

  it("throws errors with their names and messages from few bytes", async () => {
    const { size, exports } = await instantiate(`import { half, mean_below } from "./program.py";
export function meanOf(count: number): number { return mean_below(count); }
export function halfOf(count: number): number { return half(count); }`);
    expect(exports.meanOf(4)).toBe(1.5);
    const raised = thrownBy(exports, () => exports.meanOf(0));
    expect([raised.name, raised.message, raised instanceof Error]).toEqual(["ValueError", "no values", true]);
    const refused = thrownBy(exports, () => exports.halfOf(1.5));
    expect(refused).toBeInstanceOf(TypeError);
    expect(refused.message).toMatch(/count/);
    expect(exports.meanOf(2)).toBe(0.5);
    expect(size).toBeLessThan(LIMITS[target]);
  });

  it("throws ordinary errors where TypeScript catches them", async () => {
    const { exports } = await instantiate(`import { half, mean } from "./program.py";
function attempt(run: () => unknown): void {
  try { run(); } catch (error: any) {
    const own = Object.getOwnPropertyDescriptor(error, "name");
    console.log(String(error), error instanceof Error, error instanceof TypeError, error.name, error.message);
    console.log(JSON.stringify(own), Object.keys(error).join());
  }
}
attempt(() => mean([]));
attempt(() => half("a" as any));`);
    const [raised, own, refused] = printedText(exports).split("\n");
    expect(raised).toBe("ValueError: no values true false ValueError no values");
    expect(own).toBe('{"value":"ValueError","writable":true,"enumerable":true,"configurable":true} name');
    expect(refused).toMatch(/^TypeError: .* true true TypeError /);
  });
});

it.each(["standalone", "linear"] as const)("divides by one without a loop on %s", async (target) => {
  const source = "export function fraction(x: number): number { return x % 1; }";
  const { binary, errors } = await compileMulti({ "main.ts": source }, "main.ts", { target, ir: true, optimize: 3 });
  expect(errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  const { fraction } = instance.exports as { fraction(x: number): number };
  for (const x of [0, -0, 1, -1, 2.75, -2.75, 0.1, -0.1, 2 ** 53, -1e300, 5e-324, Infinity, -Infinity, NaN])
    expect(fraction(x)).toBe(x % 1);
  expect(binary.length).toBeLessThan(200);
});
