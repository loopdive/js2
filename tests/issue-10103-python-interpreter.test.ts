// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10103) Programs that js2 cannot compile run in CPython's interpreter, and the compiler says so. */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type InstalledFiles, usedPackages } from "../src/compiler/python-interpreter/packages.js";
import {
  firstImports,
  interpretedPython,
  interpreterReport,
  type PackageStore,
} from "../src/compiler/python-interpreter/program.js";
import { PythonCompileError } from "../packages/frontend-python/src/diagnostics.js";
import { runPython } from "../src/runtime/python-run.js";

const read = (name: string): Buffer =>
  readFileSync(new URL(`../third_party/cpython/interpreter${name}`, import.meta.url));
const interpreter = {
  module: new Uint8Array(read(".wasm")),
  library: JSON.parse(brotliDecompressSync(read("-library.json.br")).toString()),
};

const filesOf = (files: Readonly<Record<string, string>>): InstalledFiles =>
  new Map(Object.entries(files).map(([path, text]) => [path, () => new TextEncoder().encode(text)]));

interface Around {
  readonly beside?: Readonly<Record<string, string>>;
  readonly installed?: Readonly<Record<string, string>>;
  readonly store?: PackageStore;
}

const compile = (text: string, { beside = {}, installed = {}, store }: Around = {}) =>
  interpretedPython(
    { main: { name: "folder/main.py", text }, beside: filesOf(beside), installed: filesOf(installed) },
    interpreter,
    store,
  );

const run = async (text: string, around?: Around) => runPython((await compile(text, around)).binary);

const greeter = {
  "greeter/__init__.py":
    "from .texts import *\nfrom importlib.metadata import version\n__version__ = version('greeter-kit')\n",
  "greeter/texts.py": "def greet(name):\n    from helper import loud\n    return loud(f'Hello {name}')\n",
  "greeter/_fast.cpython-314-x86_64-linux-gnu.so": "",
  "greeter_kit-1.5.dist-info/METADATA":
    "Name: greeter-kit\nVersion: 1.5\nRequires-Dist: By_Name>=2\nRequires-Dist: other; extra == 'more'\n",
  "greeter_kit-1.5.dist-info/RECORD": "greeter/__init__.py,,\ngreeter/texts.py,,\n",
  "helper.py": "def loud(text): return text.upper() + '!'\n",
  "by_name/__init__.py": "NAME = 'by name'\n",
  "by_name-2.0.dist-info/METADATA": "Name: by-name\nVersion: 2.0\n",
  "by_name-2.0.dist-info/RECORD": "by_name/__init__.py,,\n",
  "other.py": "",
  "other-1.0.dist-info/RECORD": "other.py,,\n",
};

describe("#10103 Python in CPython's interpreter", { timeout: 60_000 }, () => {
  it("#10364 reports the guest library and WASI build to Python packages", async () => {
    const program = `import _imp, os, platform, struct, sys, sysconfig
print(repr(sys.executable), platform.libc_ver())
print(sys._stdlib_dir, sysconfig.get_path("stdlib"), os.path.isfile(os.path.join(sys._stdlib_dir, "os.py")))
get = sysconfig.get_config_var
print(get("MULTIARCH"), get("SOABI"), get("EXT_SUFFIX") == _imp.extension_suffixes()[0])
print(get("SIZEOF_VOID_P"), struct.calcsize("P"), get("SIZEOF_LONG"))
print(get("Py_DEBUG"), get("Py_GIL_DISABLED"), get("ABIFLAGS") == sys.abiflags)
print(get("CC"), get("LDSHARED"))`;
    const { output, error } = await run(program);
    expect(error).toBeUndefined();
    expect(output.trimEnd().split("\n")).toEqual([
      "'' ('', '')",
      "/python/lib/python3.14 /python/lib/python3.14 True",
      "wasm32-wasi cpython-314-wasm32-wasi True",
      "4 4 4",
      "0 0 True",
      "clang --target=wasm32-wasip1 clang --target=wasm32-wasip1 -shared",
    ]);
  });

  it("#10393 reports single-threaded WASI and keeps thread-local state after a failed start", async () => {
    const program = `import _thread, sys, threading
local = threading.local()
local.owner = threading.get_ident()
print(sys.platform, sys.thread_info.name, threading.current_thread() is threading.main_thread())
try:
    _thread.start_new_thread(lambda: None, ())
except RuntimeError:
    print("cannot start a worker")
print(local.owner == threading.get_ident(), threading.active_count())`;
    const { output, error } = await run(program);
    expect(error).toBeUndefined();
    expect(output.trimEnd().split("\n")).toEqual(["wasi pthread-stubs True", "cannot start a worker", "True 1"]);
  });

  it("runs what js2 does not compile", async () => {
    const program = `
import functools, re
from ctypes import CFUNCTYPE, Structure, c_double, c_int, sizeof
class Meta(type):
    def __call__(cls, *arguments, **named): return super().__call__(*arguments, **named)
class Point(metaclass=Meta):
    def __init__(self, x): self.__x = x
    def __repr__(self): return f"Point({self.__x!r})"
@functools.lru_cache
def add(a, b): return a + b
print(Point(2 ** 70), add("ä", "😀"), re.sub(r"\\d+", lambda m: str(int(m[0]) + 1), "a9 b10"))
class Pair(Structure): _fields_ = [("a", c_int), ("b", c_double)]
print(sizeof(Pair), CFUNCTYPE(c_double, c_double, c_int)(lambda a, b: a * b)(2.5, 4))
def deep(n): return n and 1 + deep(n - 1)
print(deep(900))
try: deep(10 ** 6)
except RecursionError as error: print(error)
`;
    expect(await run(program)).toMatchObject({
      output: "Point(1180591620717411303424) ä😀 a10 b11\n16 10.0\n900\nmaximum recursion depth exceeded\n",
      error: undefined,
      errorOutput: "",
    });
  });

  it("reports the exception that ends the program", async () => {
    const { output, error, errorOutput } = await run("print('before')\nraise ValueError('é 😀')\n");
    expect({ output, error }).toEqual({ output: "before\n", error: "ValueError: é 😀" });
    expect(errorOutput).toBe(
      'Traceback (most recent call last):\n  File "/program/main.py", line 2, in <module>\n' +
        "    raise ValueError('é 😀')\nValueError: é 😀\n",
    );
    expect(await run("import json\njson.loads('{')\n")).toMatchObject({
      error:
        "json.decoder.JSONDecodeError: Expecting property name enclosed in double quotes: line 1 column 2 (char 1)",
    });
    expect((await run("def\n")).error).toBe("SyntaxError: invalid syntax (main.py, line 1)");
    expect(await run("import sys, atexit\natexit.register(print, 'last')\nsys.exit(0)\n")).toMatchObject({
      output: "last\n",
      error: undefined,
    });
  });

  it("finds packages, their versions and files beside the program", async () => {
    const program = `
import importlib
from greeter import greet, __version__
import own.part
print(greet("Ada"), __version__, own.part.__name__, own.part.VALUE)
print(importlib.import_module("by_" + "name").NAME)
try: import other
except ImportError as error: print(error)
`;
    const beside = { "own/__init__.py": "print('own')\n", "own/part.py": "VALUE = 3\n", "stray.py": "" };
    const { binary, packages, foreign } = await compile(program, {
      beside,
      installed: { ...greeter, "other.py": "" },
    });
    expect(await runPython(binary)).toMatchObject({
      output: "own\nHELLO ADA! 1.5 own.part 3\nby name\n",
      errorOutput: "",
    });
    expect(packages).toEqual(["by_name", "greeter", "helper", "other"]);
    expect(foreign).toEqual(["greeter/_fast.cpython-314-x86_64-linux-gnu.so"]);
  });

  it("takes only what a program can import", () => {
    const { names, files } = usedPackages(["import greeter as g\n"], filesOf(greeter));
    expect(names).toEqual(["by_name", "greeter", "helper"]);
    expect([...files.keys()].filter((path) => path.startsWith("other"))).toEqual([]);
  });

  it("loads what a program starts with, up to its own files", () => {
    const text =
      '"""Text."""\n# Note\nfrom __future__ import annotations\nimport a, b.c as d  # why\nfrom e.f import (\n  g,\n)\nimport own\nimport h\n';
    expect(firstImports(text, ["own"])).toEqual(["import a, b.c as d", "from e.f import (\n  g,\n)"]);
    expect(firstImports("from a import *\nx = 1\nimport b\n", [])).toEqual(["from a import *"]);
  });

  it("leaves to the program what depends on when it runs", async () => {
    const installed = {
      "stamp.py": "import time\nLOADED = time.time()\n",
      "fails.py": "print('tried')\nraise ImportError('no part')\n",
    };
    const program = `
import json
import stamp
import random
try: import fails
except ImportError as error: print(error)
print(stamp.LOADED > 1.7e9)
print(random.random())
`;
    const { binary } = await compile(program, { installed });
    const [first, second] = [await runPython(binary), await runPython(binary)];
    expect(first.output).toMatch(/^tried\nno part\nTrue\n0\.\d+\n$/);
    expect(first.output).not.toBe(second.output);
  });

  it("keeps loaded packages, and makes the same bytes each time", async () => {
    const kept = new Map<string, Uint8Array>();
    const store = {
      get: (key: string) => kept.get(key),
      set: (key: string, module: Uint8Array) => void kept.set(key, module),
    };
    const first = await compile("import greeter\nprint(1)\n", { installed: greeter, store });
    expect(kept.size).toBe(1);
    const other = await compile("import greeter\nprint(greeter.greet('Bo'))\n", { installed: greeter, store });
    expect(kept.size).toBe(1);
    expect((await runPython(other.binary)).output).toBe("HELLO BO!\n");
    const again = await compile("import greeter\nprint(1)\n", { installed: greeter });
    expect(Buffer.compare(again.binary, first.binary)).toBe(0);
    await compile("import greeter\n", { installed: { ...greeter, "helper.py": "" }, store });
    expect(kept.size).toBe(2);
  });

  it("says what runs in the interpreter, and why", async () => {
    const refusal = new PythonCompileError("decorators are not supported", { line: 2, column: 1 });
    const program = await compile("import greeter\n", { installed: greeter });
    expect(interpreterReport("main.py", refusal, program)).toBe(
      "main.py runs in Python's interpreter. js2 cannot compile it yet: main.py:2:1: decorators are not supported\n" +
        "These packages run there too: by_name, greeter, helper\n" +
        "Missing in the program, because it is built for another machine: greeter/_fast.cpython-314-x86_64-linux-gnu.so",
    );
  });
});
