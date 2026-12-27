// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `try` in the Python files of the playground, and in those that TypeScript imports (#9892). */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const PARTS = `class Refused(ValueError):
    pass

def half(n: int) -> int:
    if n % 2:
        raise Refused(f"{n} is odd")
    return n // 2

def halves(values: list[int]) -> list[int]:
    found: list[int] = []
    for value in values:
        try:
            found.append(half(value))
        except ValueError as error:
            print("skip", error)
        finally:
            print("saw", value)
    return found

class Box:
    def __init__(self, size: int) -> None:
        if size < 0:
            raise ValueError("no size")
        self.size = size

    def cut(self) -> int:
        self.size = half(self.size)
        return self.size
`;

describe.each(["standalone", "linear"] as const)("'try' on %s", (target) => {
  const run = async (files: Record<string, string>): Promise<string[]> => {
    const result = await compileMulti(files, Object.keys(files)[0]!, { target, ir: true, deferTopLevelInit: true });
    expect(result.errors).toEqual([]);
    const lines: string[] = [];
    const onStdout = (line: string): void => void lines.push(line);
    await instantiateStandalone(result, { onStdout }).catch((error) => lines.push(String(error)));
    return lines;
  };

  it("works in a program that is one Python file", async () => {
    const main = `import json
from heapq import heappop, heappush

heap: list[int] = []
for text in ["[3, 1]", "[2", "[5]"]:
    try:
        for n in json.loads(text):
            heappush(heap, n)
    except json.JSONDecodeError as error:
        print("bad:", error)
print(heappop(heap), heap)
class Ended(Exception):
    pass

try:
    heap[9]
except IndexError as error:
    raise Ended("at the end") from error
`;
    expect(await run({ "main.py": main })).toEqual([
      "bad: Expecting ',' delimiter: line 1 column 3 (char 2)",
      "1 [3, 5]",
      "Ended: at the end",
    ]);
  });

  it("works in a file that TypeScript imports, which gets what Python does not handle as an Error", async () => {
    const main = `import { Box, half, halves } from "./parts.py";
console.log(halves([4, 3]).join());
for (const cut of [() => half(6), () => half(5), () => new Box(-1).cut(), () => new Box(2).cut() + new Box(1).cut()])
  try { console.log(cut()); } catch (error) { console.log(error instanceof Error, String(error)); }
`;
    expect(await run({ "main.ts": main, "parts.py": PARTS })).toEqual([
      "saw 4",
      "skip 3 is odd",
      "saw 3",
      "2",
      "3",
      "true Refused: 5 is odd",
      "true ValueError: no size",
      "true Refused: 1 is odd",
    ]);
  });

  it("does not let a program handle a limit of the frontend", async () => {
    const main = `def grown(n: int) -> int:
    try:
        return n * n
    except OverflowError:
        return 0
print(grown(2 ** 30))
`;
    const [report, ...more] = await run({ "main.py": main });
    expect(report).toMatch(/^OverflowError: an int beyond/);
    expect(more).toEqual([]);
  });

  it("tells the host of a limit once, and shows no report among what the program prints", async () => {
    const main = `import { grown, hello, large } from "./limits.py";
export function grow(n: number): number { return grown(n); }
export function greet(): void { hello(); }
export function trap(n: number): number { return large(n); }
`;
    const python = `def grown(n: int) -> int:
    try:
        print("before", end="")
        return n * n
    finally:
        pass
def hello() -> None:
    print("hello")
def large(n: int) -> int:
    return len("abcdefgh" * n)
`;
    const files = { "main.ts": main, "limits.py": python };
    const result = await compileMulti(files, "main.ts", { target, ir: true, deferTopLevelInit: true });
    const lines: string[] = [];
    const { exports } = await instantiateStandalone(result, { onStdout: (line) => void lines.push(line) });
    const { grow, greet, trap } = exports as Record<string, (n?: number) => unknown>;
    expect(() => grow!(2 ** 30)).toThrow("an int beyond");
    greet!();
    expect(() => grow!(2 ** 30)).toThrow("an int beyond");
    expect(() => trap!(2e8)).toThrow(WebAssembly.RuntimeError);
    expect(lines).toEqual(["before", "hello", "before"]);
  });

  it("is refused where TypeScript's code can throw inside of it", async () => {
    const files = {
      "main.py": "from other import f\ntry:\n    f()\nexcept ValueError:\n    pass\n",
      "other.ts": "export function f(): void { throw 1; }",
    };
    const { errors } = await compileMulti(files, "main.py", { target, ir: true, deferTopLevelInit: true });
    expect(errors).toMatchObject([{ line: 2, message: expect.stringContaining("'try' around code that can raise") }]);
  });
});
