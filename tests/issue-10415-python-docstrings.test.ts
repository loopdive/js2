// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10415 CPython builtin signatures and offline help", { timeout: 60_000 }, () => {
  it("binds positional-only and keyword-only arguments using the original C signatures", async () => {
    const program = `import inspect, math, sysconfig
print(sysconfig.get_config_var("WITH_DOC_STRINGS"))
print(inspect.signature(len), inspect.signature(list.append), inspect.signature([].append))
sig = inspect.signature(sorted)
print(sig)
print(sig.bind([2, 1], reverse=True).arguments)
try: sig.bind(iterable=[])
except TypeError: print("positional only")
close = inspect.signature(math.isclose)
try: close.bind(1, 2, 0.1)
except TypeError: print("keyword only")`;
    expect(await linesOf(program)).toEqual([
      "1",
      "(obj, /) (self, object, /) (object, /)",
      "(iterable, /, *, key=None, reverse=False)",
      "{'iterable': [2, 1], 'reverse': True}",
      "positional only",
      "keyword only",
    ]);
  });

  it("reads bytecode for frozen library modules without enabling runtime writes", async () => {
    const program = `import importlib.util, os, pydoc, stat, sys
print("runpy" in sys.modules)
import runpy
for mod in (os, stat, runpy):
    cache = importlib.util.cache_from_source(mod.__file__)
    print(mod.__spec__.origin, pydoc.synopsis(cache) == mod.__doc__.splitlines()[0])
    print(os.access(cache, os.W_OK))
print(sys.dont_write_bytecode, sys.pycache_prefix)`;
    expect(await linesOf(program)).toEqual([
      "False",
      "frozen True",
      "False",
      "frozen True",
      "False",
      "frozen True",
      "False",
      "True None",
    ]);
  });

  it("renders the builtin documentation and Python language topics without a server", async () => {
    const program = `import contextlib, io, os, pydoc
output = io.StringIO()
with contextlib.redirect_stdout(output):
    help("yield")
print(output.getvalue().strip().splitlines()[0])
print(pydoc.render_doc(len, renderer=pydoc.plaintext).strip().splitlines()[-1].strip())
print(pydoc.Doc().getdocloc(os).rsplit("/", 1)[-1])
css = pydoc._url_handler("pydoc_data/_pydoc.css", "text/css")
print("background-color:" in css)`;
    expect(await linesOf(program)).toEqual([
      'The "yield" statement',
      "Return the number of items in a container.",
      "os#module-os",
      "True",
    ]);
  });
});
