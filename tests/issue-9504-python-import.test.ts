// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9504) `import { mean } from "./stats.py"` in TypeScript: both languages in one Wasm module. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CompileOptions, type CompileResult, compileMulti, compileProject } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const STATS = `import math

LIMIT = 3
names = ["Ada", "Grace"]
calls = 0

def mean(values: list[float]) -> float:
    if len(values) == 0:
        raise ValueError("mean of nothing")
    total = 0.0
    for value in values:
        total += value
    return total / len(values)

def halves(values: list[int]) -> list[int]:
    values.append(100)
    return [values[0] // 2, values[-1] // 2]

def is_even(n: int) -> bool:
    return n % 2 == 0

def label(text: str, count: int = 2, strong: bool = False) -> str:
    return f"{text}{'!' if strong else ''} {count}"

def table(rows: list[list[str]]) -> list[list[str]]:
    rows[0].append("end")
    return rows

def count_call() -> None:
    global calls
    calls += 1
    print("call", calls)

def root(x: float) -> float:
    return math.sqrt(x)

def delete(new: int) -> int:
    return new + 1

def _hidden() -> int:
    return 1

print("stats ready")
`;

const TREE = `class Node:
    def __init__(self, key: int, left: "Node | None" = None) -> None:
        self.key = key
        self.left = left
        self.tags: list[str] = []
        self._secret = 1

    def depth(self) -> int:
        return 1 if self.left is None else 1 + self.left.depth()

    def leftmost(self) -> "Node":
        return self if self.left is None else self.left.leftmost()

    def tag(self, text: str) -> None:
        self.tags.append(text)

    def __repr__(self) -> str:
        return f"Node({self.key})"

def chain(length: int) -> Node:
    node = Node(0)
    for key in range(1, length):
        node = Node(key, node)
    return node

def largest(nodes: list[Node]) -> Node | None:
    best: Node | None = None
    for node in nodes:
        if best is None or node.key > best.key:
            best = node
    return best
`;

describe.each(["standalone", "linear"] as const)("a Python import on %s", (target) => {
  const compile = (
    main: string,
    python: Record<string, string>,
    options: CompileOptions = {},
  ): Promise<CompileResult> =>
    compileMulti({ "main.ts": main, ...python }, "main.ts", { target, ir: true, ...options });

  async function run(main: string, python: Record<string, string>, options?: CompileOptions): Promise<string[]> {
    const result = await compile(main, python, options);
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    return printedText(instance.exports).trimEnd().split("\n");
  }

  it("carries numbers, strings, truth values, lists and defaults", async () => {
    const lines = await run(
      `import { mean, halves, is_even, label, table, count_call, root, delete as next, LIMIT, names } from "./stats.py";
console.log(mean([1, 2, 4.5]), is_even(4), is_even(-3), root(2), next(1), LIMIT, names.join());
console.log(label("a"), label("b", 5), label("c", undefined, true));
const given = [9, 2];
console.log(halves(given).join(), given.join());
console.log(table([["x"], []]).map((row) => row.join("+")).join("|"));
count_call(); console.log("between"); count_call();
console.log(1 / halves([-0])[0]!);`,
      { "stats.py": STATS },
    );
    expect(lines).toEqual([
      "stats ready",
      "2.5 true false 1.4142135623730951 2 3 Ada,Grace",
      "a 2 b 5 c! 2",
      "4,50 9,2",
      "x+end|",
      "call 1",
      "between",
      "call 2",
      "Infinity",
    ]);
  });

  it("throws Python's exceptions as errors, and a TypeError for a value of another type", async () => {
    const lines = await run(
      `import { mean, is_even, label, root, table } from "./stats.py";
import { Node } from "./tree.py";
const attempt = (what: () => unknown): void => {
  try { console.log("no error", String(what())); } catch (error) {
    console.log(error instanceof TypeError, error instanceof Error, String(error));
  }
};
const other = (value: unknown): any => value;
attempt(() => mean([]));
attempt(() => root(-1));
attempt(() => mean([1, other("2")]));
attempt(() => mean(other({ length: 0 })));
attempt(() => is_even(0.5));
attempt(() => is_even(2 ** 53));
attempt(() => is_even(NaN));
attempt(() => is_even(other(true)));
attempt(() => is_even(other(undefined)));
attempt(() => label(other(null)));
attempt(() => label("\\u{1f600}"));
attempt(() => table(other([["a", 1]])));
attempt(() => new Node(1, other({ key: 1 })));
attempt(() => { new Node(1).key = 1.5; });
attempt(() => new Node(1, null).depth());`,
      { "stats.py": STATS, "tree.py": TREE },
    );
    expect(lines).toEqual([
      "stats ready",
      "false true ValueError: mean of nothing",
      "false true ValueError: math domain error",
      "true true TypeError: mean(): 'values' has to be list[float]",
      "true true TypeError: mean(): 'values' has to be list[float]",
      "true true TypeError: is_even(): 'n' has to be int",
      "true true TypeError: is_even(): 'n' has to be int",
      "true true TypeError: is_even(): 'n' has to be int",
      "true true TypeError: is_even(): 'n' has to be int",
      "true true TypeError: is_even(): 'n' has to be int",
      "true true TypeError: label(): 'text' has to be str",
      "true true TypeError: label(): 'text' has to be str",
      "true true TypeError: table(): 'rows' has to be list[list[str]]",
      "true true TypeError: Node(): 'left' has to be Node",
      "true true TypeError: Node.key has to be int",
      "no error 1",
    ]);
  });

  it("keeps an instance the same object on both sides", async () => {
    // An object that `console.log` could write in full makes the module large and slow to compile, hence the texts.
    const lines = await run(
      `import { Node, chain, largest } from "./tree.py";
const show = (...values: unknown[]): void => console.log(values.map(String).join(" "));
const leaf = new Node(7), top = new Node(1, leaf);
show(top.depth(), top.left === leaf, top.leftmost() === leaf, leaf.left === null, leaf.leftmost() === leaf);
leaf.key += 10;
show(largest([top, leaf]), largest([top, leaf]) === leaf, largest([]) === null, leaf instanceof Node);
leaf.tag("a"); leaf.tag("b");
show(leaf.tags.join(), "_secret" in leaf);
leaf.tags = ["c"];
top.left = null;
show(leaf.tags.join(), top.depth(), chain(5).depth(), chain(3).left === chain(3).left);
class Named extends Node { constructor(readonly name: string) { super(3); } }
const named = new Named("n");
show(named.name, named.key, named.leftmost() === named, chain(1) instanceof Named);`,
      { "tree.py": TREE },
    );
    expect(lines).toEqual([
      "2 true true true true",
      "Node(17) true true true",
      "a,b false",
      "c 1 5 false",
      "n 3 true false",
    ]);
  });

  it("takes classes without __init__, a None default, and names that JavaScript uses", async () => {
    const lines = await run(
      `import { Plain, Empty, list0, first, text, copy } from "./m.py";
console.log(new Plain().four(), String(new Empty() instanceof Empty), String(first(new list0(3))!.n), text());
console.log(copy([new list0(5)]).map((item) => String(item!.n)).join(), String(first()));`,
      {
        "m.py": `# don't
class Empty:
    pass

class Plain:
    def four(self) -> int:
        return 4

class list0:
    def __init__(self, n: int) -> None:
        self.n = n

def first(item: list0 = None) -> list0:
    return item

def copy(items: list[list0]) -> list[list0]:
    return items

def text() -> str:
    return "DEBUG mode"
`,
      },
      { define: { DEBUG: "1" } },
    );
    expect(lines).toEqual(["4 true 3 DEBUG mode", "5 null"]);
  });

  it("gives properties and static methods to TypeScript", async () => {
    const python = `class Box:
    def __init__(self, size: int) -> None:
        self.size = size

    @property
    def size(self) -> int:
        return self._size

    @size.setter
    def size(self, size: int) -> None:
        if size < 0:
            raise ValueError("too small")
        self._size = size

    @property
    def other(self) -> "Box | None":
        return Box(self.size - 1) if self.size else None

    @staticmethod
    def add(a: int, b: int = 2) -> int:
        return a + b

    @classmethod
    def parse(cls, text: str) -> "Box":
        return cls(int(text))
`;
    const lines = await run(
      `import { Box } from "./box.py";
const box = Box.parse("3");
box.size += 2;
console.log(box.size, box.other!.size, new Box(0).other === null, Box.add(1), Box.add(1, 5), box instanceof Box);
try { box.size = -1; } catch (error) { console.log((error as Error).message, box.size); }`,
      { "box.py": python },
    );
    expect(lines).toEqual(["5 4 true 3 6 true", "too small 5"]);
  });

  it("starts the modules in the order of the imports, and passes on what a start throws", async () => {
    const python = {
      "a.py": 'print("a")\ndef a() -> int:\n    return 1\n',
      "b.py": 'print("b")\ndef a() -> int:\n    return 2\n',
    };
    const wrong = 'x = [1]\nprint("wrong")\nprint(x[1])\ndef f() -> None:\n    pass\n';
    const imports = `import { a as second } from "./b.py";\nimport { a } from "./a.py";\n`;
    expect(await run(`${imports}console.log(a(), second());`, python)).toEqual(["b", "a", "1 2"]);
    const result = await compile(
      `import { f } from "./wrong.py";\nf(); console.log("after");`,
      { "wrong.py": wrong },
      { deferTopLevelInit: true },
    );
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    let ended = false;
    try {
      (instance.exports.__module_init as () => void)();
    } catch {
      ended = true;
    }
    expect([ended, printedText(instance.exports)]).toEqual([true, "wrong\n"]);
  });

  it("exports to the host and optimizes", async () => {
    const main = `import { mean } from "./stats.py";\nexport function run(n: number): number { return mean([n, n + 1]); }`;
    const result = await compile(main, { "stats.py": STATS }, { optimize: 3, sourceMap: true });
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    expect((instance.exports.run as (n: number) => number)(4)).toBe(4.5);
  });
});

describe("what the compiler reports", () => {
  it("checks the calls against Python's annotations", async () => {
    const main = `import { mean, _hidden, calls } from "./stats.py";\nmean("a"); mean();`;
    const files = { "main.ts": main, "stats.py": STATS };
    const { errors } = await compileMulti(files, "main.ts", { ir: true, checkTypes: true });
    expect(errors.map(({ code, line }) => `${line}: ${code}`)).toEqual(["1: 2305", "1: 2305", "2: 2345", "2: 2554"]);
  });

  it("refuses to use a name that the Python file has not, also without a check of the types", async () => {
    const files = { "main.ts": `import { _hidden } from "./stats.py";\nconsole.log(_hidden);`, "stats.py": STATS };
    const { success, errors } = await compileMulti(files, "main.ts", { ir: true });
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file: "main.ts", line: 1, message: expect.stringContaining("_hidden") }]);
  });

  it("names the place in the Python file", async () => {
    const python = "def f(x: int) -> int:\n    return x\n\ndef g(x: dict) -> int:\n    return 1\n";
    const result = await compileMulti({ "main.ts": 'import { f } from "./m.py";\nf(1);', "m.py": python }, "main.ts", {
      ir: true,
    });
    expect(result.success).toBe(false);
    expect(result.errors).toMatchObject([{ file: "m.py", line: 4, column: 10, severity: "error" }]);
  });

  it.each([
    ["def f(x: int = 5.0) -> int:\n    return x\n", 1, "the default of 'x' has to be of type int, not float"],
    ["class C:\n    x: int\n    def f(self) -> int:\n        return self.x\n", 1, "no __init__ that assigns them"],
    ["a = 0\nif a > 1:\n    q = 1\ndef f() -> int:\n    return q\n", 4, "f() may run before 'q' has a value"],
    ["class C:\n    def __init__(self) -> None:\n        self.constructor = 1\n", 1, "a member 'constructor'"],
    [
      "class C:\n    def toString(self) -> int:\n        return 1\n    def __str__(self) -> str:\n        return ''\n",
      1,
      "a member 'toString'",
    ],
  ])("refuses at the place in the Python file: %j", async (python, line, message) => {
    const files = { "main.ts": 'import "./m.py";', "m.py": python };
    const { success, errors } = await compileMulti(files, "main.ts", { ir: true });
    expect(success).toBe(false);
    expect(errors).toMatchObject([{ file: "m.py", line, message: expect.stringContaining(message) }]);
  });

  it("refuses a file that has the name of the module for a Python file", async () => {
    const files = { "main.ts": 'import "./m.py";', "m.py": "", "m.py.ts": "export {};" };
    expect((await compileMulti(files, "main.ts", { ir: true })).errors).toMatchObject([{ file: "m.py" }]);
  });

  it("finds the file on disk", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-python-"));
    try {
      writeFileSync(join(directory, "m.py"), "def f(x: int) -> int:\n    return x + 1\n");
      writeFileSync(
        join(directory, "main.ts"),
        'import { f } from "./m.py";\nexport function run(): number { return f(1); }',
      );
      const result = await compileProject(join(directory, "main.ts"), { ir: true });
      expect(result.errors).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      expect((instance.exports.run as () => number)()).toBe(2);
      writeFileSync(join(directory, "main.ts"), 'import { f } from "./missing.py";\nf(1);');
      expect((await compileProject(join(directory, "main.ts"), { ir: true })).errors[0]?.message).toContain(
        "missing.py",
      );
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
