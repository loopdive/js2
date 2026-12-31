"""Read the configured WASI build for extension.py and for the embedded standard library."""

import json
import pathlib
import shlex
import sys
import sysconfig
from sysconfig.__main__ import _parse_makefile

TARGET_FLAGS = {
    "wasm32-wasi": ("--target=wasm32-wasip1",),
    "wasm32-wasi-threads": ("--target=wasm32-wasip1-threads", "-pthread"),
}


def sysconfig_name(multiarch, abiflags=""):
    return f"_sysconfigdata_{abiflags}_wasi_{multiarch}"


# The side-module builder in extension.py targets the bundled interpreter.
SYSCONFIG = sysconfig_name("wasm32-wasi")


def read_settings(build):
    settings = _parse_makefile(build / "Makefile")
    with (build / "pyconfig.h").open() as header:
        sysconfig.parse_config_h(header, settings)
    return settings


def guest_settings(build):
    """Keep ABI and feature information. Only the extension builder needs host paths and commands."""
    settings = read_settings(build)
    target = TARGET_FLAGS.get(settings["MULTIARCH"])
    if not target or settings["SIZEOF_VOID_P"] != 4:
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
        flags = [arg for arg in args if arg in target or arg in ("-shared", "-fPIC")]
        guest[key] = shlex.join(driver + flags)
    guest.update(prefix="/python", exec_prefix="/python")
    return dict(sorted(guest.items()))


if __name__ == "__main__":
    config = guest_settings(pathlib.Path(sys.argv[1]))
    name = sysconfig_name(config["MULTIARCH"], config["ABIFLAGS"])
    print(json.dumps({f"{name}.py": f"build_time_vars = {config!r}\n"}))
