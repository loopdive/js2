// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9520) `from helpers import shout` in a Python file, where `helpers.ts` lies beside it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileMulti, compileProject } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const HELPERS = `
export let hits = 0;
export function shout(text: string, times = 2, end?: string): string {
  hits++;
  return text.toUpperCase() + "!".repeat(times) + (end ?? ".");
}
export const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
export function flags(first: boolean, second = -1.5): boolean { return first && second < 0; }
export function rows(count: number): string[][] {
  return Array.from({ length: count }, (_, index) => ["row", String(index)]);
}
export function fail(what: string): void { throw new RangeError(what); }
export function lie(): number { return "no number" as any; }
function hidden(): void { console.log("renamed"); }
export { hidden as shown };
`;

const COUNTER = `
export class Counter {
  #count: number;
  label = "none";
  next: Counter | null = null;
  seen: Map<string, number> = new Map();
  constructor(readonly name: string, start: number = 3) { this.#count = start; }
  get count(): number { return this.#count; }
  add(by: number): Counter { this.#count += by; return this; }
  history(): string[] { return [this.name, this.label]; }
  toString(): string { return \`Counter(\${this.name})\`; }
}
export class Tally extends Counter {
  override add(by: number): Counter { return super.add(by * 10); }
}
export abstract class Shape { abstract area(): number; }
export class Odd {
  count = 1;
  text: string | null = null;
  constructor(what: string | null, readonly note?: string) {}
  get hidden(): number { return 1; }
  private set hidden(value: number) {}
  static of(x: number): number { return x; }
  of(x: number): number { return x + 1; }
}
export function odd(): Odd { return new Odd(null); }
export function shape(): Shape { return new (class extends Shape { area(): number { return 4; } })(); }
class OnlyType {}
export type { OnlyType };
export function largest(counters: Counter[]): Counter | undefined {
  return counters.toSorted((a, b) => b.count - a.count)[0];
}
`;

describe.each(["standalone", "linear"] as const)("Python uses TypeScript on %s", (target) => {
  async function run(files: Record<string, string>): Promise<string[]> {
    const result = await compileMulti(files, "main.ts", { target, ir: true });
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    return printedText(instance.exports).trimEnd().split("\n");
  }

  it("calls functions with numbers, strings, truth values, lists and defaults", async () => {
    const lines = await run({
      "main.ts": `import { work } from "./work.py";
import { hits } from "./helpers.ts";
const before = hits;
work([1, 2.5]);
console.log(before, hits);`,
      "helpers.ts": HELPERS,
      "work.py": `from helpers import shout, total as summed, flags
from .helpers import (
    rows,
    shown,
)

def work(values: list[float]) -> None:
    print(shout("a"), shout("b", 1), shout("c", len(values)))
    print(summed(values), summed([1, 2]), int(summed([])))
    print(flags(True), flags(True, 1), flags(False))
    for row in rows(2):
        row.append("x")
        print(row[0], row[1], len(row))
    shown()

print("start", shout("d", 0))
`,
    });
    expect(lines).toEqual([
      "start D.",
      "A!!. B!. C!!.",
      "3.5 3.0 0",
      "True False False",
      "row 0 3",
      "row 1 3",
      "renamed",
      "1 4",
    ]);
  });

  it("keeps an object the same on both sides", async () => {
    const lines = await run({
      "main.ts": `import { make, twice, count_of, same } from "./work.py";
import { Counter, Tally } from "./counter.ts";
const made = make("a"), tally = new Tally("t", 1);
const other: any = { count: 1 };
console.log(String(made instanceof Counter), made.count, made.label, String(made.next === made));
console.log(String(twice(tally) === tally), tally.count, String(same(tally, tally)), String(same(tally, made)));
console.log(String(twice(null) === null), String(same(null, null)), String(same(null, made)));
try { count_of(other); } catch (error) { console.log(String(error)); }
try { count_of(null as any); } catch (error) { console.log(String(error)); }`,
      "counter.ts": COUNTER,
      "work.py": `from counter import Counter, largest

def make(name: str) -> Counter:
    counter = Counter(name)
    counter.add(1).add(2.5)
    counter.label = "made"
    counter.next = counter
    print(counter, counter.name, counter.history()[1], counter.next is counter, counter == Counter(name))
    best = largest([Counter("small", 1), Counter("big", 9)])
    print(best, best.next is None, largest([]) is None)
    return counter

def twice(counter: Counter | None) -> Counter | None:
    if counter is not None:
        counter.add(counter.count)
    return counter

def same(a: Counter | None, b: Counter | None) -> bool:
    return a is b

def count_of(counter: Counter) -> float:
    return counter.count
`,
    });
    expect(lines).toEqual([
      "Counter(a) a made True False",
      "Counter(big) True True",
      "true 6.5 made true",
      "true 11 true false",
      "true true false",
      "TypeError: count_of(): 'counter' has to be Counter",
      "AttributeError: 'NoneType' object has no attribute 'count'",
    ]);
  });

  it("passes on what TypeScript throws, and refuses a value of another type", async () => {
    const lines = await run({
      "main.ts": `import { failing, lying } from "./work.py";
for (const what of [() => failing("too far"), () => lying()])
  try { what(); } catch (error) { console.log(error instanceof RangeError, String(error)); }`,
      "helpers.ts": HELPERS,
      "work.py": `from helpers import fail, lie

def failing(what: str) -> None:
    fail(what)
    print("not reached")

def lying() -> float:
    return lie()
`,
    });
    expect(lines).toEqual(["true RangeError: too far", "false TypeError: what lie() returns has to be float"]);
  });

  it("takes whole numbers as numbers, and a class as far as Python knows its types", async () => {
    const lines = await run({
      "main.ts": 'import "./work.py";',
      "numbers.ts": `export class Box { value = 0.5; values: number[] = []; self(): Box { return this; } }
export function deep(rows: number[][]): number { return rows.flat().reduce((sum, value) => sum + value, 0); }`,
      "counter.ts": COUNTER,
      "work.py": `from numbers import Box, deep
from counter import Odd, odd, Shape, shape

one = 1
some = [1, 2]
box = Box()
box.value = 2
box.values = some
print(box.value, len(box.values))
box.self().value = one
box.values = [1, 2.5, 3]
print(box.value, box.values[1], deep([[1, 2.5], some, []]))
print(odd().count, odd().of(1), shape().area())
`,
    });
    expect(lines).toEqual(["2.0 2", "1.0 2.5 6.5", "1.0 2.0 4.0"]);
  });

  it("starts an imported file first, also one that Python does not use", async () => {
    const lines = await run({
      "main.ts": 'import "./work.py";',
      "quiet.ts": 'console.log("quiet"); export function unused(): void {}',
      "lib/index.ts": 'console.log("lib"); export function used(): number { return 1; }',
      "work.py": 'from quiet import unused\nfrom lib import used\nprint("work", used())\n',
    });
    expect(lines).toEqual(["quiet", "lib", "work 1.0"]);
  });

  it("lets both files use each other, and Python's classes in TypeScript's signatures", async () => {
    const lines = await run({
      "main.ts": `import { start } from "./geometry.py";\nstart();`,
      "shapes.ts": `import { Point, scale } from "./geometry.py";
export function farther(a: Point, b: Point | null): Point { return b && b.x > a.x ? b : new Point(a.x + scale(1)); }`,
      "geometry.py": `from shapes import farther

class Point:
    def __init__(self, x: float) -> None:
        self.x = x

def scale(x: float) -> float:
    return x * 100

def start() -> None:
    far = Point(5.0)
    print(farther(Point(1.0), far) is far, farther(far, None).x)
`,
    });
    expect(lines).toEqual(["True 105.0"]);
  });
});

describe("what the compiler reports", () => {
  it.each([
    ["from missing import f\n", 1, "there is no TypeScript file for it"],
    ["from . import helpers\n", 1, "there is no TypeScript file for it"],
    ["import math\nfrom helpers import nothing\n", 2, "exports no function or class 'nothing'"],
    ["from helpers import bad\n", 1, "the type 'Map<string, number>' has no counterpart"],
    ["from helpers import open\n", 1, "does not declare what it returns"],
    ["from helpers import two\n", 1, "several signatures"],
    ["from helpers import one\none('a')\n", 2, "the argument 'x' of one() has to be of type float, not str"],
    ["from helpers import one\none()\n", 2, "one() needs a value for 'x'"],
    ["from helpers import one\none = 1\n", 2, "is a function and a variable"],
    ["one(1)\nfrom helpers import one\n", 1, "one() may run before 'one' has a value"],
    ["def f() -> None:\n    from helpers import one\n", 2, "an import inside of another statement"],
    ["from helpers import make\n", 1, "imported in the same statement"],
    ["from counter import Shape\nShape()\n", 2, "Python cannot make a Shape"],
    ["from counter import Counter\nCounter('a').count = 1\n", 2, "'count' cannot be changed"],
    ["from counter import Counter\nprint(Counter('a').seen)\n", 2, "of a type that Python knows"],
    ["from counter import Tally\nTally('a', 1)\n", 2, "Python cannot make a Tally"],
    ["from counter import Odd, odd\nodd().hidden = 1\n", 2, "'hidden' cannot be changed"],
    ["from counter import Odd, odd\nprint(odd().text)\n", 2, "of a type that Python knows"],
    ["from counter import OnlyType\n", 1, "exports no function or class"],
    ["from counter import Counter\nCounter('a').reset()\n", 2, "has no method 'reset'"],
  ])("refuses at the place in the Python file: %j", async (python, line, message) => {
    const helpers = `import { Counter } from "./counter.ts";
export function bad(x: Map<string, number>): void {}
export function open(x: number) { return x; }
export function two(x: number): void;
export function two(x: string): void;
export function two(x: any): void {}
export function one(x: number): number { return x; }
export function make(): Counter { return new Counter("a"); }`;
    const files = { "main.ts": 'import "./m.py";', "m.py": python, "helpers.ts": helpers, "counter.ts": COUNTER };
    const { success, errors } = await compileMulti(files, "main.ts", { ir: true });
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file: "m.py", line, message: expect.stringContaining(message) }]);
  });

  it("finds the TypeScript files on disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-python-"));
    try {
      mkdirSync(join(directory, "lib"));
      mkdirSync(join(directory, "code"));
      const write = (name: string, text: string) => writeFileSync(join(directory, name), text);
      write("lib/one.ts", 'import { two } from "./two.ts";\nexport function one(): number { return two(); }');
      write("lib/two.ts", "export const two = (): number => 2;");
      write("code/three.ts", "export function three(): number { return 3; }");
      write(
        "code/m.py",
        '"""\nfrom trap import nothing\n"""\n' +
          "import math; from ..lib.one import one\nfrom.three import three\ndef f() -> float:\n    return one() + three()\n",
      );
      write("code/trap.ts", 'throw new Error("a docstring imports nothing");');
      write("main.ts", 'import { f } from "./code/m.py";\nexport function run(): number { return f(); }');
      const result = await compileProject(join(directory, "main.ts"), { ir: true });
      expect(result.errors).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      expect((instance.exports.run as () => number)()).toBe(5);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
