// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9629) Tuples in Python. `tuples.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { pythonProgram } from "../src/frontend/python/program.js";
import { compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

it("refuses what it would not run as Python does", () => {
  const refused: Record<string, RegExp> = {
    "t = ()": /an empty tuple is not supported/,
    "t = (1, 2)\ni = 1\nprint(t[i])": /the index of a tuple\[int, int\] has to be a constant from -2 to 1/,
    "t = (1, 2)\nprint(t[2])": /has to be a constant from -2 to 1/,
    "t = (1, 2)\nt[0] = 3": /has no elements to assign/,
    "a, b = (1, 2, 3)": /2 targets cannot take the 3 values/,
    "a, b = 1": /a value of type int has no elements/,
    "a = b = 1, 2": /an assignment to several targets/,
    "t = (1, 2)\nt = (1, 'a')": /has to be of type tuple\[int, int\], not tuple\[int, str\]/,
    "t = (1, 2)\nprint(t is t)": /'is' between tuple/,
    "print((1, [1]) == (1, [1]))": /'==' between list\[int\] and list\[int\]/,
    "print((1, 2) < 3)": /'<' between tuple\[int, int\] and int/,
    "tuple = 3\ndef f(t: tuple[int, int]) -> None:\n    pass": /the program gives 'tuple' another meaning/,
    "class A:\n    def tuple(self) -> int:\n        return 1\n    def f(self) -> tuple[int, int]:\n        return 1, 2":
      /'tuple' can be the method of the class here/,
  };
  for (const [source, reason] of Object.entries(refused)) expect(() => pythonProgram(source, "m.py")).toThrow(reason);
});

it.each(["standalone", "linear"] as const)("keeps tuples to a file that TypeScript imports on %s", async (target) => {
  const python = `
best = (0.0, "none")
class Track:
    def __init__(self) -> None:
        self.last = (0.0, 0.0)
        self.count = 0
    def add(self, x: float, y: float) -> None:
        self.last = (x, y)
        self.count += 1
    def end(self) -> tuple[float, float]:
        return self.last
class Pair:
    def __init__(self, both: tuple[int, int]) -> None:
        self.first = both[0]
def pair(n: int) -> Pair:
    return Pair((n, n))
def split(value: float) -> tuple[int, float]:
    return int(value), value - int(value)
def whole(value: float) -> int:
    first, _ = split(value)
    return first
`;
  const main = `import { Pair, pair, Track, whole } from "./m.py";
const track = new Track();
track.add(1, 2);
console.log(track.count, whole(3.5), Object.getOwnPropertyNames(Track.prototype).sort().join());
console.log(pair(4).first);
try { new Pair(); } catch (error) { console.log(String(error)); }`;
  const { errors, binary } = await compileMulti({ "main.ts": main, "m.py": python }, "main.ts", { target, ir: true });
  expect(errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  expect(printedText(instance.exports)).toBe(
    "1 3 add,constructor,count\n4\nTypeError: only Python can make a Pair, which takes a tuple\n",
  );
  const other = { "main.ts": 'import { split } from "./m.py";\nconsole.log(split(1));', "m.py": python };
  expect((await compileMulti(other, "main.ts", { target, ir: true })).errors.length).toBeGreaterThan(0);
});
