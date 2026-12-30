"""Read the configured WASI build for extension.py and for the embedded standard library."""

import json
import pathlib
import shlex
import sys
import sysconfig
from sysconfig.__main__ import _parse_makefile

SYSCONFIG = "_sysconfigdata__wasi_wasm32-wasi"


def read_settings(build):
    settings = _parse_makefile(build / "Makefile")
    with (build / "pyconfig.h").open() as header:
        sysconfig.parse_config_h(header, settings)
    return settings


def guest_settings(build):
    """Keep ABI and feature information. Only the extension builder needs host paths and commands."""
    settings = read_settings(build)
    if settings["MULTIARCH"] != "wasm32-wasi" or settings["SIZEOF_VOID_P"] != 4:
        raise ValueError(f"{build} is not a wasm32-wasi CPython build")
    keys = (
        "ABIFLAGS", "EXT_SUFFIX", "HOST_GNU_TYPE", "LDLIBRARY", "LIBRARY",
        "MULTIARCH", "SHLIB_SUFFIX", "SOABI", "VERSION",
    )
    guest = {key: settings[key] for key in keys}
    for key, value in settings.items():
        if isinstance(value, int) and key.startswith(("ALIGNOF_", "HAVE_", "Py_", "SIZEOF_", "WITH_")):
            guest[key] = value
    # Keep only target flags. The paths of tools, sysroots and local defines belong to the builder.
    for key in ("CC", "LDFLAGS", "LDSHARED"):
        args = shlex.split(settings[key])
        driver = [] if key == "LDFLAGS" else [pathlib.Path(args.pop(0)).name]
        flags = [arg for arg in args if arg in ("--target=wasm32-wasip1", "-shared", "-fPIC")]
        guest[key] = shlex.join(driver + flags)
    guest.update(prefix="/python", exec_prefix="/python")
    return dict(sorted(guest.items()))


if __name__ == "__main__":
    config = guest_settings(pathlib.Path(sys.argv[1]))
    print(json.dumps({f"{SYSCONFIG}.py": f"build_time_vars = {config!r}\n"}))
