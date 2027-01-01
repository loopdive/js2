# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Check cache creation and reuse on modules created after interpreter startup."""
import importlib.util
import os
import sys
import tempfile

enabled = not sys.flags.dont_write_bytecode
assert enabled == (not sys.dont_write_bytecode)
assert sys.pycache_prefix is None

with tempfile.TemporaryDirectory() as folder:
    name = "guest_cache_example"
    source = os.path.join(folder, name + ".py")
    cache = importlib.util.cache_from_source(source)
    sys.path.insert(0, folder)

    def write(value):
        with open(source, "w") as file:
            file.write(f"value = {value}")

    write(42)
    assert importlib.import_module(name).value == 42
    assert os.path.exists(cache) == enabled

    # An application can change the policy for later imports.
    sys.dont_write_bytecode = False
    module = importlib.reload(sys.modules[name])
    assert os.path.isfile(cache)
    compiled = []
    sys.addaudithook(lambda event, args: compiled.append(args[1]) if event == "compile" else None)
    assert importlib.reload(module).value == 42
    assert source not in compiled
    # Change the source length so invalidation is independent of clock resolution.
    write(1234)
    assert importlib.reload(module).value == 1234
    assert source in compiled
    sys.path.pop(0)
    del sys.modules[name]
print("bytecode", enabled)
