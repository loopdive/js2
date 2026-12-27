// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10094) Imports inside of Python packages. The expected texts are CPython 3.13's. */
import { describe, expect, it } from "vitest";
import { moduleFinder } from "../src/compiler/python-files.js";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

const PACKAGE = {
  "site/shop/__init__.py": `"""A shop."""
from .prices import *
from .prices import _hidden as shown
from . import parts
from .parts.wheel import Wheel, name as wheel_name
__all__ = ["price", "Wheel", "parts"]
`,
  "site/shop/prices.py": `import math as _math
base = 2
def price(count):
    return base * count
_hidden = "hidden"
`,
  "site/shop/parts/__init__.py": "from ..prices import base\nlabel = __name__, __package__\n",
  "site/shop/parts/wheel.py": `from . import label
from .. import prices as p
from ..prices import price
name = __name__, __package__
class Wheel:
    cost = price(3) + p.base
`,
  "site/plain/inner/tool.py": "from .other import x\nfrom ..top import y\n",
  "site/plain/inner/other.py": "x = 1\n",
  "site/plain/top.py": "y = 2\n",
  "site/both.py": "which = 'module'\n",
  "site/both/__init__.py": "which = 'package'\n",
  "site/late.py": "which = 'late'\n",
  "app/late.py": "which = 'beside the program'\n",
  "site/broken/__init__.py": "from .half import missing\n",
  "site/broken/half.py": "import absent_package\n",
  "site/circle/__init__.py": "from . import a\n",
  "site/circle/a.py": "from . import b\none = 1\n",
  "site/circle/b.py": "from . import a\ndef get():\n    return a.one\n",
};

const files = new Map(Object.entries(PACKAGE));
const find = moduleFinder(
  ["app/", "site/"],
  (path) => files.get(path),
  (path) => [...files.keys()].some((name) => name.startsWith(path)),
);

async function run(text: string): Promise<string> {
  const { output, error } = await runPython(compileEvaluatedPython({ name: "app/main.py", text }, find));
  return output + (error ?? "");
}

describe("Python packages", () => {
  it.each([
    [
      "relative imports",
      "import shop\nprint(shop.price(4), shop.shown, shop.Wheel.cost, shop.wheel_name, shop.parts.label, shop.parts.base)",
      "8 hidden 8 ('shop.parts.wheel', 'shop.parts') ('shop.parts', 'shop.parts') 2\n",
    ],
    [
      "import * with __all__",
      "from shop import *\nprint(price(1), Wheel.cost)\ntry:\n    print(shown)\nexcept NameError as e:\n    print(e)",
      "2 8\nname 'shown' is not defined\n",
    ],
    [
      "import * without __all__",
      "from shop.prices import *\nprint(base, price(2))\ntry:\n    _hidden\nexcept NameError as e:\n    print(e)",
      "2 4\nname '_hidden' is not defined\n",
    ],
    ["a folder without code", "from plain.inner import tool\nprint(tool.x, tool.y)", "1 2\n"],
    ["a package in front of a module", "import both\nprint(both.which)", "package\n"],
    ["the program's folder in front of others", "import late\nprint(late.which)", "beside the program\n"],
    ["modules that import each other", "import circle\nprint(circle.a.b.get())", "1\n"],
    [
      "a missing package that the program does without",
      `for attempt in range(2):
    try:
        import broken
    except ModuleNotFoundError as e:
        print("no", e)
try:
    from shop import nothing
except ImportError as e:
    print(e)
try:
    import shop.parts.nothing
except ImportError as e:
    print(e)
`,
      `no No module named 'absent_package'
no No module named 'absent_package'
cannot import name 'nothing' from 'shop' (site/shop/__init__.py)
No module named 'shop.parts.nothing'
`,
    ],
    [
      "relative imports that lead nowhere",
      "try:\n    from . import x\nexcept ImportError as e:\n    print(e)",
      "attempted relative import with no known parent package\n",
    ],
  ])("%s", async (_, program, expected) => {
    expect(await run(program)).toBe(expected);
  });

  it("refuses a module of Python that is missing here, where the program uses it", () => {
    expect(() => compileEvaluatedPython({ name: "main.py", text: "import ssl\nssl.x" }, find)).toThrow(
      "line 2, column 1: the module 'ssl' is not supported",
    );
  });

  it("names a package that nobody has", () => {
    expect(() => compileEvaluatedPython({ name: "main.py", text: "import absent_package" }, find)).toThrow(
      "line 1, column 1: Python raises ModuleNotFoundError here: No module named 'absent_package'",
    );
  });
});
