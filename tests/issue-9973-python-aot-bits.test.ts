// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, outcomeOf, runPython } from "../src/compiler/python-program.js";

const source = `
def mask(x: int, y: int) -> int: return x & y
def union(x: int, y: int) -> int: return x | y
def toggle(x: int, y: int) -> int: return x ^ y
def left(x: int, n: int) -> int: return x << n
def right(x: int, n: int) -> int: return x >> n
def invert(x: int) -> int: return ~x
def flags(a: bool, b: bool) -> None:
    print(a & b, a | b, a ^ b, a << b, a & 3, ~b)
def change(x: int) -> int:
    x <<= 34
    x |= 9
    x ^= 1
    x >>= 3
    x &= 7
    return x
flags(True, False)
flags(True, True)
`;

const max = Number.MAX_SAFE_INTEGER;
const overflow = "OverflowError: an int beyond 2**53 - 1 is not supported";

describe.each(["wasmgc", "linear"] as const)("Python bit operations on %s", (backend) => {
  it("uses the high bits and the sign of integer parameters, preserving boolean results", async () => {
    const { exports: f, output, error } = await runPython(compilePython(source, { backend }));
    expect(error).toBeUndefined();
    expect(output).toBe("False True True 1 1 -1\nTrue True False 2 1 -2\n");
    expect(f.change!(11)).toBe(1);
    expect(f.invert!(-max)).toBe(max - 1);
    for (const x of [-max, -4294967297, -1, 0, 1, 4294967297, max]) {
      for (const y of [-11, 0, 2 ** 32, max - 1]) {
        const a = BigInt(x);
        const b = BigInt(y);
        expect(f.mask!(x, y)).toBe(Number(a & b));
        expect(f.union!(x, y)).toBe(Number(a | b));
        expect(f.toggle!(x, y)).toBe(Number(a ^ b));
      }
      for (const n of [0, 1, 31, 32, 52, 53, 63, 64, 65, max]) {
        expect(f.right!(x, n)).toBe(Number(BigInt(x) >> BigInt(n)));
        const product = x === 0 ? 0 : x * 2 ** n;
        if (Number.isSafeInteger(product)) expect(f.left!(x, n)).toBe(product);
        else expect(outcomeOf(f, () => f.left!(x, n)).error).toBe(overflow);
      }
    }
    for (const shift of [f.left!, f.right!])
      expect(outcomeOf(f, () => shift(0, -1)).error).toBe("ValueError: negative shift count");
    for (const call of [() => f.mask!(-max, -2), () => f.toggle!(-1, max), () => f.invert!(max)])
      expect(outcomeOf(f, call).error).toBe(overflow);
  });
});

it("leaves operations on a tensor element for the compiled program", async () => {
  const text = `import torch
n = torch.tensor([5]).item()
print(n & 3, n | 8, n ^ 2, n << 35, -n >> 1, ~n)
print((n > 0) & (n < 3), (n > 0) ^ (n < 3), (n < 0) | (n > 2))
`;
  const { output, error } = await runPython(compileEvaluatedPython({ name: "bits.py", text }, () => undefined));
  expect(error).toBeUndefined();
  expect(output).toBe("1 13 7 171798691840 -3 -6\nFalse True True\n");
});

it("refuses floating point operands at their source location", () => {
  for (const value of ["~1.0", "1.5 & 1", "3 >> 2.0"])
    expect(() => compilePython(`print(${value})`, { backend: "wasmgc" })).toThrow(/line 1, column 7: .*float/);
});
