"""Writes the module from which `sysconfig` takes the settings of the Python that a package is built for.

CPython's own build writes it by running the new Python, which needs a WASI host.
Usage: extension-settings.py <folder of the interpreter's build> <folder for the module>
"""

import pathlib
import sys
import sysconfig
from sysconfig.__main__ import _parse_makefile

build, out = map(pathlib.Path, sys.argv[1:])
settings = _parse_makefile(build / "Makefile")
with open(build / "pyconfig.h") as header:
    sysconfig.parse_config_h(header, settings)
out.mkdir(parents=True, exist_ok=True)
(out / "_sysconfigdata__wasi_wasm32-wasi.py").write_text(f"build_time_vars = {settings!r}\n")
