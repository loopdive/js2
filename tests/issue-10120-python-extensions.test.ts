// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10120) Parts of packages in C become a part of a program that runs in CPython's interpreter. */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { interpretedPython } from "../src/compiler/python-interpreter/program.js";
import { withCustomSection } from "../src/emit/wasm-sections.js";
import { parseObject } from "../src/link/reader.js";
import { runPython } from "../src/runtime/python-run.js";

const read = (path: string) => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)));
const interpreter = {
  module: read("third_party/cpython/interpreter.wasm"),
  library: JSON.parse(brotliDecompressSync(read("third_party/cpython/interpreter-library.json.br")).toString()),
};
/** Built by `scripts/cpython-interpreter/extension.py` from the files beside it. */
const FILE = "tally.cpython-314-wasm32-wasi.so";
const tally = read(`tests/fixtures/python/extension/${FILE}`);
const duo = read("tests/fixtures/python/multiphase/duo.abi3.so");
const text = (value: string) => () => new TextEncoder().encode(value);

const compile = (
  program: string,
  installed: Readonly<Record<string, () => Uint8Array>>,
  beside: Readonly<Record<string, () => Uint8Array>> = {},
) =>
  interpretedPython(
    {
      main: { name: "main.py", text: program },
      beside: new Map(Object.entries(beside)),
      installed: new Map(Object.entries(installed)),
    },
    interpreter,
  );

describe("#10120 parts of packages in C", { timeout: 60_000 }, () => {
  it("goes on from what a part did when it was loaded", async () => {
    const packaged = {
      "words/__init__.py": text("from words.tally import *\nadd(1)\n"),
      [`words/${FILE}`]: () => tally,
    };
    const program = `
import words
print(words.name(), words.add(4), words.name(), words.longest(["a", "abcd", "ab"]))
try: words.add("x")
except TypeError as error: print(error)
try: words.longest([1])
except TypeError as error: print(error)
print(words.tally.__name__, words.Mark.__hash__)
`;
    const { binary, foreign } = await compile(program, packaged);
    expect(foreign).toEqual([]);
    expect(await runPython(binary)).toMatchObject({
      output:
        "one 5 many 4\n'str' object cannot be interpreted as an integer\nbad argument type for built-in operation\nwords.tally None\n",
      errorOutput: "",
    });
  });

  it("loads a part beside the program, and one that is first used when the program runs", async () => {
    const program =
      "import time\nprint(time.time() > 0)\nimport tally\nprint(tally.name(), tally.add(1), tally.name())\n";
    const { binary } = await compile(program, {}, { [FILE]: () => tally });
    expect((await runPython(binary)).output).toBe("True\nnone 1 one\n");
  });

  it("ends with a message where a part throws an exception in C++", async () => {
    const program = "import tally\nprint(tally.add(5000))\ntry: tally.add(-2)\nexcept Exception: print('caught')\n";
    const { binary } = await compile(program, {}, { [FILE]: () => tally });
    expect(await runPython(binary)).toMatchObject({
      output: "1000\n",
      error: expect.stringMatching(/^Fatal Python error: .*threw an exception in C\+\+/),
      errorOutput: expect.stringContaining('File "/program/main.py", line 3'),
    });
  });

  it("maps guest memory while keeping the filesystem and network restrictions", async () => {
    const program = `
import mmap, os, socket, ssl
print(ssl.Purpose.SERVER_AUTH.shortname, open(os.devnull, "w").write("text"), repr(open(os.devnull).read()))
with mmap.mmap(-1, 10) as memory:
    memory[:4] = b'maps'
    print(memory[:4])
with socket.socket() as client:
    try: client.connect(("192.0.2.1", 443))
    except OSError as error: print(error)
try: open("new", "w")
except OSError as error: print(error)
`;
    const { binary } = await compile(program, {});
    expect((await runPython(binary)).output).toBe(
      "serverAuth 4 ''\nb'maps'\n[Errno 40] Network unreachable\n" + "[Errno 69] Read-only file system: 'new'\n",
    );
  });

  it("uses a Python-owned descriptor from a C extension after freeing a resolver sublist", async () => {
    const { binary } = await compile(
      `import peers, socket
with socket.create_server(('localhost', 0)) as listener, socket.socket() as client:
    peers.send_message(client.fileno(), str(listener.getsockname()[1]))
    peer, source = listener.accept()
    with peer:
        print(source == client.getsockname(), peer.recv(5))`,
      {},
      { "peers.abi3.so": () => read("tests/fixtures/python/loopback/peers.abi3.so") },
    );
    expect(await runPython(binary)).toMatchObject({ output: "True b'hello'\n", error: undefined });
  });

  it("leaves in the program only what its host calls", async () => {
    const { binary } = await compile("import tally\n", { [FILE]: () => tally });
    const names = parseObject("program", binary).exports.map(({ name }) => name);
    expect(names).toContain("__module_init");
    expect(names.filter((name) => /^_?Py/.test(name))).toEqual([]);
  });

  it("names what is built for another Python", async () => {
    const installed = {
      "package/__init__.py": text(""),
      "package/a.cpython-313-wasm32-emscripten.so": () => tally,
      "package/b.abi3.so": text("ELF"),
      "package/tally.abi3.so": () => tally,
    };
    const { binary, foreign } = await compile("from package import tally\nprint(tally.name())\n", installed);
    expect(foreign).toEqual(["package/a.cpython-313-wasm32-emscripten.so", "package/b.abi3.so"]);
    expect((await runPython(binary)).output).toBe("none\n");
  });

  it("#10397 loads multiple initializers from the same package file across the snapshot", async () => {
    const program = `from words import duo
import ctypes, importlib.util, os, sys
from importlib.machinery import ExtensionFileLoader
def load(name, path):
    loader = ExtensionFileLoader(name, path)
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod
path = duo.__spec__.origin
print(path, duo.__file__ == path, isinstance(duo.__loader__, ExtensionFileLoader))
print("words.duo" in sys.builtin_module_names, duo.order, open(path, "rb").read(4).hex())
os.symlink(path, "/tmp/link.so")
for name, filename in (("other.extra", path), ("café", "/tmp/link.so"), ("extra", path)):
    module = load(name, filename)
    print(module.__name__, module.__file__, module.order)
with open("/tmp/copy.so", "wb") as target:
    target.write(open(path, "rb").read())
for name, filename in (("missing", path), ("tally", path), ("extra", "/tmp/copy.so")):
    try: load(name, filename)
    except ImportError: print("missing", name)
for library, symbol in ((ctypes.pythonapi, "PyInit_extra"), (ctypes.CDLL(path), "Py_GetVersion")):
    try: library[symbol]
    except AttributeError: print("private", symbol)
import tally
print(tally.name())`;
    const { binary } = await compile(program, {
      "words/__init__.py": text(""),
      "words/duo.abi3.so": () => duo,
      [FILE]: () => tally,
    });
    expect(await runPython(binary)).toMatchObject({
      output: [
        "/packages/words/duo.abi3.so True True",
        "False 1 0061736d",
        "other.extra /packages/words/duo.abi3.so 2",
        "café /tmp/link.so 3",
        "extra /packages/words/duo.abi3.so 4",
        "missing missing",
        "missing tally",
        "missing extra",
        "private PyInit_extra",
        "private Py_GetVersion",
        "none",
        "",
      ].join("\n"),
      errorOutput: "",
    });
  });

  it("#10397 resolves untagged libraries by the guest working directory", async () => {
    const program = `from words import duo
import ctypes, os
os.chdir("/packages/words")
handle = ctypes.CDLL("./duo.so")
print(duo.__file__, handle._handle == ctypes.CDLL(duo.__file__)._handle)
print(bool(handle.PyInit_extra))
os.chdir("/tmp")
try: ctypes.CDLL("./duo.so")
except OSError: print("no match")`;
    const { binary } = await compile(program, { "words/__init__.py": text(""), "words/duo.so": () => duo });
    expect(await runPython(binary)).toMatchObject({
      output: "/packages/words/duo.so True\nTrue\nno match\n",
      errorOutput: "",
    });
  });

  it("#10397 keeps separate images for identical libraries beside the program and in a package", async () => {
    const program = `import duo
from words import duo as installed
print(duo.__file__, installed.__file__, duo.order, installed.order)`;
    const { binary } = await compile(
      program,
      { "words/__init__.py": text(""), "words/duo.abi3.so": () => duo },
      { "duo.abi3.so": () => duo },
    );
    expect((await runPython(binary)).output).toBe("/program/duo.abi3.so /packages/words/duo.abi3.so 1 1\n");
  });

  it("#10397 rejects an initializer with the wrong Wasm signature before the guest calls it", async () => {
    const invalid = Buffer.from(duo);
    const step = "__wasm_apply_data_relocs";
    const offset = invalid.indexOf(step);
    expect(offset).toBeGreaterThan(0);
    invalid.write("PyInit_invalid".padEnd(step.length, "_"), offset);
    await expect(compile("import duo\n", { "duo.abi3.so": () => invalid })).rejects.toThrow(
      /PyInit_invalid.*must take no arguments and return a Python object pointer/,
    );
  });

  it("names what a part needs and the interpreter lacks", async () => {
    const renamed = Buffer.from(tally);
    renamed.write("PyList_Sizf", renamed.indexOf("PyList_Size"));
    await expect(compile("import tally\n", { [FILE]: () => renamed })).rejects.toThrow(
      `${FILE} needs functions that the interpreter does not have: PyList_Sizf`,
    );
  });

  it.each([
    ["scale", 1, 9],
    ["factor", 0, 9],
    ["apply", 1, 18],
    ["scale", 0, 2 ** 32 + 9],
  ])("#10571 rejects invalid callback metadata for %s slot %i", async (name, index, kind) => {
    const math = read("tests/fixtures/python/ctypes/math.so");
    const payload = Buffer.from(JSON.stringify([[name, index, kind]]));
    const invalid = withCustomSection(math, "js2.callbacks", payload);
    await expect(
      compile("import samples\n", {
        "samples/__init__.py": text(""),
        "samples/math.so": () => invalid,
      }),
    ).rejects.toThrow("Invalid callback declaration");
  });

  it("#10571 resolves data per library and distinguishes callbacks from opaque pointers", async () => {
    const math = read("tests/fixtures/python/ctypes/math.so");
    const program = `import ctypes as c
import samples
a = c.CDLL("/packages/samples/alpha.so")
b = c.CDLL("/packages/samples/beta.so")
factor = c.c_int.in_dll(a, "factor")
print(factor.value, b.scale(2))
factor.value = 11
print(a.scale(2), b.scale(2))
increment = c.CFUNCTYPE(c.c_int, c.c_int)(lambda v: v + 3)
wide = c.CFUNCTYPE(c.c_longlong, c.c_longlong)(lambda v: v - 1)
print(a.apply(2, increment))
a.twice.argtypes = [type(wide), c.c_longlong]
a.twice.restype = c.c_longlong
print(a.twice(wide, 2**40))
p = c.cast(increment, c.c_void_p)
print(a.opaque(p) == p.value)
try:
    b.apply(2, wide)
except TypeError:
    print("wrong signature")
for name in ("__wasm_apply_data_relocs", "Py_GetVersion"):
    try: a[name]
    except AttributeError: print("private", name)`;
    const { binary } = await compile(program, {
      "samples/__init__.py": text(""),
      "samples/alpha.so": () => math,
      "samples/beta.so": () => math,
    });
    expect(await runPython(binary)).toMatchObject({
      output:
        "7 14\n22 14\n25\n1099511627774\nTrue\nwrong signature\nprivate __wasm_apply_data_relocs\nprivate Py_GetVersion\n",
      errorOutput: "",
    });
  });
});
