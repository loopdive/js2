// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9872: a list of numbers crosses the border between TypeScript and Python without a copy where nobody can tell. */
import { describe, expect, it } from "vitest";
import { PythonCode } from "../packages/frontend-python/src/code.js";
import { ListOwnership } from "../packages/frontend-python/src/imported/ownership.js";
import { parsePython } from "../packages/frontend-python/src/parser.js";
import { compileMulti } from "../src/index.js";
import { checkArrays } from "./helpers/array-claims.js";
import { engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";
import { HOLE_F64_BITS } from "../src/shared/contracts/f64-value-markers.js";
import { printedText } from "../src/shared/contracts/native-output.js";

/** `f` gets the list `a`. Whether it only borrows that, and whether its caller owns what it returns. */
const FUNCTIONS: readonly [body: string, borrows: boolean, givesAway: boolean][] = [
  ["return [a[0]]", true, true],
  ["b = [1.0]\n    b.append(a[0])\n    b[0] = a[1]\n    return b", true, true],
  ["b = a[0]\n    for x in a:\n        b += x\n    return [b, float(len(a))]", true, true],
  ["if a:\n        print(a, f'{a}')\n    while not a:\n        pass\n    return [0.0] * 3", true, true],
  ["return new(a)", true, true],
  ["return f(a, n - 1) if n > 0 else [a[0]]", true, false],
  ["print(f(a, n - 1))\n    return [a[0]]", true, true],
  ["return a", false, false],
  ["b = a\n    return [b[0]]", false, true],
  ["b = [1.0]\n    b = a\n    return b", false, false],
  ["a.append(1.0)\n    return [a[0]]", false, true],
  ["a[0] = 1.0\n    return [a[0]]", false, true],
  ["a[0] += 1.0\n    return [a[0]]", false, true],
  ["a.pop()\n    return [a[0]]", false, true],
  ["global kept\n    kept = a\n    return [a[0]]", false, true],
  ["global kept\n    kept = [1.0]\n    return kept", true, false],
  ["return kept", true, false],
  ["b = [1.0]\n    keep(b)\n    return b", true, false],
  ["keep(a)\n    return [1.0]", false, true],
  ["b = [1.0]\n    Box(b)\n    return b", true, false],
  ["Box(a)\n    return [1.0]", false, true],
  ["return Box(a).items", false, false],
  ["return same(a)", false, false],
  ["b = [1.0]\n    c = [b]\n    return b if c else [2.0]", true, false],
  ["for b in [[1.0]]:\n        return b\n    return [1.0]", true, false],
  ["for i, x in enumerate(a):\n        print(i, x)\n    return list(reversed(a))", true, false],
  ["for x, y in zip(a, enumerate(a)):\n        print(x, y)\n    return [sum(a), max(a)]", true, true],
  ["global seen\n    seen = iter(a)\n    return [1.0]", false, true],
  ["global seen\n    seen = each(a)\n    return [1.0]", false, true],
  ["global seen\n    seen = (a[0] for i in range(3))\n    return [1.0]", false, true],
  ["global seen\n    seen = lambda: a[0]\n    return [1.0]", false, true],
  ["heapify(a)\n    return [1.0]", false, true],
  ["n, a[0] = 1, 2.0\n    return [1.0]", false, true],
  ["n = a[0] = 2.0\n    return [1.0]", false, true],
  ["for a[0] in [1.0]:\n        pass\n    return [1.0]", false, true],
  ["del a[0]\n    return [1.0]", false, true],
  ["yield a[0]", false, false],
];

const moduleWith = (body: string): string => `from heapq import heapify
kept = [1.0]
class Box:
    def __init__(self, items: list[float]) -> None:
        self.items = items
def keep(items: list[float]) -> None:
    global kept
    kept = items
def same(items: list[float]) -> list[float]:
    return items
def each(items: list[float]) -> Iterator[float]:
    for item in items:
        yield item
def new(items: list[float]) -> list[float]:
    return [items[0], 2.0]
def f(a: list[float], n: int = 0) -> list[float]:
    ${body}
`;

describe("#9872 what a function does with its lists", () => {
  it.each(FUNCTIONS)("%s", (body, borrows, givesAway) => {
    const home = {} as ConstructorParameters<typeof PythonCode>[1];
    const { module } = new PythonCode(parsePython(moduleWith(body)), home);
    const ownership = new ListOwnership(module);
    expect([ownership.borrows("f", 0), ownership.givesAway("f")]).toEqual([borrows, givesAway]);
  });
});

const PYTHON = `kept = [0.5]

class Box:
    def __init__(self, items: list[float]) -> None:
        self.items = items

    def total(self, more: list[float]) -> float:
        return total(self.items) + total(more)

def total(values: list[float]) -> float:
    result = 0.0
    for value in values:
        result += value
    return result

def keep(values: list[float]) -> None:
    global kept
    kept = values

def what_is_kept() -> list[float]:
    return kept

def grow(values: list[float]) -> float:
    values.append(100.0)
    values[0] = 50.0
    return total(values)

def same(values: list[float]) -> list[float]:
    return values

def doubled(values: list[float]) -> list[float]:
    result: list[float] = []
    for value in values:
        result.append(value * 2.0)
    return result

def whole(values: list[int]) -> str:
    return f"{values}"

def counted(count: int) -> list[int]:
    result: list[int] = []
    for i in range(count):
        result.append(i)
    return result

def difference(left: list[float], right: list[float]) -> float:
    return total(left) - total(right)

def first(values: list[float], names: list[str], times: float) -> float:
    return values[0] * times

def named(values: list[float], name: str) -> float:
    return values[0]

def pair(value: float) -> list[float]:
    return [value, value + 1.0]
`;

const TYPESCRIPT = `import { Box, counted, difference, doubled, first, grow, keep, named, pair, same, total, what_is_kept, whole } from "./lists.py";
class Point { x: number; constructor(x: number) { this.x = x; } }
const p = new Point(3);
function attempt(f: () => unknown): void {
  try { console.log(String(f())); } catch (error) { console.log(String(error)); }
}
function text(values: number[]): string {
  let all = "";
  for (const value of values) all += (all ? "," : "") + value;
  return all;
}
const a: number[] = [1, 2, p.x];
attempt(() => total(a));
a.push(4);
attempt(() => total(a) + "," + difference(a, a));
keep(a);
a[0] = 1000;
attempt(() => text(what_is_kept()));
const kept = what_is_kept();
kept.push(7);
kept[1] = 9;
attempt(() => text(what_is_kept()) + ";" + text(kept));
attempt(() => grow(a) + ";" + text(a));
const other = same(a);
other[0] = 5;
attempt(() => a[0] + "," + other[0] + "," + other.length);
const twice = doubled(a);
twice.push(1);
twice.length = 2;
attempt(() => text(twice) + ";" + text(doubled(a)) + ";" + total(twice));
const box = new Box(a);
a.pop();
attempt(() => text(box.items) + ";" + box.total(a));
box.items.push(1);
attempt(() => box.items.length);
attempt(() => whole([1, -0, p.x]));
attempt(() => whole([1, p.x / 2]));
attempt(() => whole([2 ** 53, p.x]));
attempt(() => whole([p.x, -(2 ** 53 - 1)]));
attempt(() => total([p.x, NaN]));
attempt(() => total([p.x, Infinity]));
attempt(() => { const holes = [p.x]; holes.length = 3; return total(holes); });
attempt(() => { const far = [p.x]; far[50000000] = 1; return total(far); });
attempt(() => { const odd = [p.x]; odd[-1] = 5; odd[0.5] = 5; return total(odd); });
attempt(() => { const empty: number[] = []; return total(empty) + "," + doubled(empty).length; });
const count = counted(4);
count.push(4);
attempt(() => text(count.map((x) => x * x)) + ";" + text(counted(2)));
const marked = new Float64Array(new BigUint64Array([${HOLE_F64_BITS}n]).buffer)[0]!;
attempt(() => text(pair(marked)));
attempt(() => pair(marked)[0] === undefined);
const names = new Proxy(["x"], { get(target: any, key: any) { a[0] = -1; return target[key]; } });
a[0] = 6;
attempt(() => first(a, names, 2) + "," + a[0]);
const long = counted(8388610);
long.length = 8388609;
attempt(() => long.length + "," + long[8388609] + "," + total(long));
const { charCodeAt } = String.prototype;
a[0] = 6;
String.prototype.charCodeAt = function (index: number) { a[0] = -1; return charCodeAt.call(this, index); };
attempt(() => named(a, "x") + "," + a[0]);
String.prototype.charCodeAt = charCodeAt;
let sum = 0;
for (const x of pair(p.x)) sum += x;
attempt(() => sum);
`;

const PRINTED = [
  "6",
  "10,0",
  "1,2,3,4",
  "1,2,3,4;1,9,3,4,7",
  "159;1000,2,3,4",
  "1000,5,4",
  "2000,4;2000,4,6,8;2004",
  "1000,2,3,4;2014",
  "4",
  "[1, 0, 3]",
  "TypeError: whole(): 'values' has to be list[int]",
  "TypeError: whole(): 'values' has to be list[int]",
  "[3, -9007199254740991]",
  "NaN",
  "Infinity",
  "TypeError: total(): 'values' has to be list[float]",
  "TypeError: total(): 'values' has to be list[float]",
  "3",
  "0,0",
  "0,1,4,9,16;0,1",
  "NaN,NaN",
  "false",
  "12,-1",
  "8388609,undefined,35184376283136",
  "6,-1",
  "7",
];

describe.each(["standalone", "linear"] as const)("#9872 lists on %s", { timeout: 120_000 }, (target) => {
  async function printed(files: Record<string, string>): Promise<string[]> {
    const { success, errors, binary } = await compileMulti(files, "main.ts", { ir: true, target });
    expect(errors.map(({ message }) => message)).toEqual([]);
    expect(success).toBe(true);
    const { instance } = await WebAssembly.instantiate(binary, {});
    (instance.exports._start as (() => void) | undefined)?.();
    return printedText(instance.exports).trimEnd().split("\n");
  }

  it("a change on one side does not reach the other", async () => {
    expect(await printed({ "main.ts": TYPESCRIPT, "lists.py": PYTHON })).toEqual(PRINTED);
  });

  it("TypeScript that Python calls can change its array meanwhile", async () => {
    const lists = `from .disturb import disturb
def total(values: list[float]) -> float:
    result = 0.0
    for value in values:
        disturb()
        result += value
    return result
`;
    const files = {
      "main.ts": `import { total } from "./lists.py";
import { a } from "./disturb.js";
console.log(total(a));`,
      "disturb.ts": `class Point { x: number; constructor(x: number) { this.x = x; } }
export const a: number[] = [1, 2, new Point(3).x];
export function disturb(): void { a[2] = 100; a.push(5); }`,
      "lists.py": lists,
    };
    expect(await printed(files)).toEqual(["6"]);
  });

  it("(#10852) two Python files can call the same TypeScript", async () => {
    const files = {
      "main.ts": `import { twice } from "./first.py";\nconsole.log(twice(2));`,
      "first.py": `from .between import between
def twice(x: float) -> float:
    return between(x) * 2.0
`,
      "between.ts": `import { once } from "./second.py";\nexport function between(x: number): number { return once(x) + 0.5; }`,
      "second.py": `from .held import add
def once(x: float) -> float:
    return add(x) + add(x)
`,
      "held.ts": `class Held { n: number; constructor(n: number) { this.n = n; } }
const held = new Held(1);
export function add(x: number): number { held.n += x; return held.n; }`,
    };
    expect(await printed(files)).toEqual(["17"]);
  });
});

/** The body of a function, and the texts of exactly the arrays in it that are proven ones. */
const ARRAYS: readonly [name: string, body: string, proven: readonly string[]][] = [
  ["an array", "const a = [1, 2]; return Array.isArray(a) + a[0];", ["[1, 2]"]],
  [
    "an array or null",
    "const f = (a) => Array.isArray(a); return f(p.x > 5 ? [1] : null) + '' + f([2]);",
    ["[1]", "[2]"],
  ],
  [
    "an array or undefined",
    "const f = (a) => Array.isArray(a); return f(p.x > 5 ? [1] : undefined) + '' + f([2]);",
    ["[1]", "[2]"],
  ],
  ["an array or a text", "const f = (a) => Array.isArray(a); return f('x') + '' + f([2]);", []],
  ["what an effect stands before", "let n = 0; const a = [1]; return (n++, Array.isArray)(a) + '' + n;", []],
  ["what another object has", "const o = { is: Array.isArray }; const a = [1]; return o.is(a);", []],
  ["an optional call", "const a = [1]; return Array.isArray?.(a);", []],
  [
    "another `isArray`",
    "const a = [1]; const { isArray } = Array; Array.isArray = (x) => x.length + 5; try { return Array.isArray(a); } finally { Array.isArray = isArray; }",
    [],
  ],
  [
    "an empty array beside one of numbers",
    "const f = (a) => { let n = 0; for (const x of a) n += x; return n; }; return f([]) + f([1.5]);",
    ["[]", "[1.5]"],
  ],
  [
    "one beside an array of texts",
    "const f = (a) => { let n = ''; for (const x of a) n += x; return n; }; return f([]) + f(['a']);",
    ["[]", "['a']"],
  ],
  [
    "one beside both",
    "const f = (a) => a.length; const g = (a) => a.length; const e = []; return f(e) + f([1]) + g(e) + g(['a']);",
    [],
  ],
  [
    "two empty ones",
    "const f = (a) => a.length; const e = []; const o = []; o.length = 2; return f(e) + f(o) + (o[0] ?? 5);",
    ["[]", "[]"],
  ],
];

describe("#9872 proven arrays", { timeout: 120_000 }, () => {
  it.each(ARRAYS)("%s", async (_, body, proven) => {
    const source = `${POINT} const p = new P(1, 2); function test() { return p.who() + (() => { ${body} })(); }`;
    const { makers, wrong } = checkArrays(`${source}\ntest();`);
    expect({ wrong, makers: [...makers].sort() }).toEqual({ wrong: [], makers: [...proven].sort() });
    for (const target of ["standalone", "linear"])
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});
