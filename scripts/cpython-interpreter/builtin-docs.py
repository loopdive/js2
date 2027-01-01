# Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Read the public metadata after CPython has split out Argument Clinic signatures."""
import builtins
import json
import sys
import types

docs = {
    name: (value.__doc__, value.__text_signature__)
    for name, value in sorted(vars(builtins).items())
    if isinstance(value, (type, types.BuiltinFunctionType))
    and value.__module__ == "builtins"
}
print(json.dumps([".".join(map(str, sys.version_info[:3])), docs]))
