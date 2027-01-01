// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python range protocols on %s", (backend) => {
  async function check(text: string, output: string) {
    const binary = compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
    expect(await runPython(binary)).toMatchObject({ output, error: undefined });
  }
  it("uses sequence keys for huge ranges without enumeration", async () => {
    await check(
      `for r in [range(3), range(0), range(2, 3, 15), range(2**100), range(2**150, 2**149, -2**76)]:
    print(hash(r), r.__hash__(), range.__hash__(r))
print({range(5, 5): 42}[range(4, -1)])
print({range(2, 3, 50): 5}[range(2, 3, 99)])
r = range(2**101, -1, -2)
print(range.index(r, 2), r.count(True), False in r)
`,
      `1831225011 1831225011 1831225011
862634636 862634636 862634636
-685124766 -685124766 -685124766
258129517 258129517 258129517
-14430999 -14430999 -14430999
42
5
1267650600228229401496703205375 0 True
`,
    );
  });
  it("preserves reflected equality and step-first index effects", async () => {
    await check(
      `calls = []
class Probe:
    def __eq__(self, n):
        calls.append(n)
        return n % 2 == 0
p = Probe()
print(range(1, 6).index(p), calls)
print(range.count(range(5), p), calls)
class Index:
    def __init__(self, n): self.n = n
    def __index__(self):
        calls.append(self.n)
        return self.n
s = slice(Index(9), Index(1), Index(-2))
print(slice.indices(s, 7), range(7)[s], calls)
`,
      `1 [1, 2]
3 [1, 2, 0, 1, 2, 3, 4]
(6, 1, -2) range(6, 1, -2) [1, 2, 0, 1, 2, 3, 4, -2, 9, 1, -2, 9, 1]
`,
    );
  });
  it("consumes skipped input and fills only exhausted zip columns", async () => {
    await check(
      `from itertools import islice, zip_longest
a = iter(range(10))
print(list(islice(a,4,2)),next(a))
b = iter(range(10))
print(list(islice(b,2,5,4)),next(b))
print(list(zip_longest([], 'ab', [3], fillvalue=9)))
print(list(zip_longest()))
for args in [([], -1), ([], 1, 2, 0), ([], 2**35)]:
    try: print(list(islice(*args)))
    except ValueError as e: print(e)
`,
      `[] 4
[2] 5
[(9, 'a', 3), (9, 'b', 9)]
[]
Stop argument for islice() must be None or an integer: 0 <= x <= sys.maxsize.
Step for islice() must be a positive integer or None.
Stop argument for islice() must be None or an integer: 0 <= x <= sys.maxsize.
`,
    );
  });
  it("tracks collisions across resize, copy and difference", async () => {
    await check(
      `s = {None, 0, 1, -1, 2, -2, 5, -5, 19, -19, 20, -20, 21, -21, 30, -30, 99, -99}
print(list(s))
print(list(s - {0}))
print({100, 1, 50},list({30,1,2}))
print(list({-23,-38,-1,35,78,59,19,-23,-37,-6,3,4,32,43,-19,38,29,15,-56,21,40,1,-23,68,-60,-63,-18,-21,51,-52,74}))
`,
      `[0, 1, 2, 5, 19, 20, 21, -99, 30, None, -30, 99, -21, -20, -19, -1, -5, -2]
[1, 2, 5, 19, 20, 21, -99, 30, None, -30, 99, -21, -20, -19, -1, -5, -2]
{1, 50, 100} [1, 2, 30]
[1, 3, 4, 15, 19, 21, 29, 32, 35, 38, 40, 43, 51, 59, -63, 68, -60, -56, 74, -52, 78, -38, -37, -23, -21, -19, -18, -6, -1]
`,
    );
  });
});
