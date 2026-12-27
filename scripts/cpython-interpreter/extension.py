"""Builds a package with parts in C, C++ or Rust for the interpreter, from its source, with the package's own build.

Usage: python3.14 extension.py <work folder of build.sh> <package, such as regex==2026.12.28, or a folder>
         <folder for packages> [<options of `pip wheel` for the build>]
"""

import hashlib
import io
import json
import os
import pathlib
import subprocess
import sys
import sysconfig
import tarfile
import tempfile
import tomllib
import urllib.request
import zipfile
from sysconfig.__main__ import _parse_makefile

HERE = pathlib.Path(__file__).resolve().parent
RUST_TARGET = "wasm32-wasip1"
SYSCONFIG = "_sysconfigdata__wasi_wasm32-wasi"


def fetch(address):
    with urllib.request.urlopen(address) as answer:
        return answer.read()


def source_of(package, folder):
    """The folder with the source of `package`, unpacked into `folder` if it comes from PyPI."""
    if os.path.isdir(package):
        return pathlib.Path(package)
    name, _, version = package.partition("==")
    releases = json.loads(fetch(f"https://pypi.org/pypi/{name}/{version + '/' if version else ''}json"))["urls"]
    source = next(release for release in releases if release["packagetype"] == "sdist")
    data = fetch(source["url"])
    if hashlib.sha256(data).hexdigest() != source["digests"]["sha256"]:
        raise SystemExit(f"{source['url']} is not what PyPI says")
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        archive.extractall(folder, filter="data")
    return next(pathlib.Path(folder).iterdir())


def write_settings(work, folder):
    """What builds ask Python and Meson for: the settings of the interpreter instead of this computer's Python."""
    settings = _parse_makefile(work / "interpreter" / "Makefile")
    with open(work / "interpreter" / "pyconfig.h") as header:
        sysconfig.parse_config_h(header, settings)
    folder.mkdir(exist_ok=True)
    (folder / f"{SYSCONFIG}.py").write_text(f"build_time_vars = {settings!r}\n")
    (folder / "meson.ini").write_text(f"""[binaries]
c = {compiler(work, "clang")}
cpp = {compiler(work, "clang++")}
ar = '{work}/wasi-sdk/bin/llvm-ar'
strip = '{work}/wasi-sdk/bin/llvm-strip'
[properties]
longdouble_format = 'IEEE_QUAD_LE'
[host_machine]
system = 'wasi'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
""")


def compiler(work, name):
    return [str(HERE / "compiler.sh"), str(work), name]


def rust_environment(work, settings):
    """For cargo, whoever calls it: maturin and setuptools-rust go by its variables."""
    (settings / "pyo3.txt").write_text("""implementation=CPython
version=3.14
shared=true
pointer_width=32
ext_suffix=.cpython-314-wasm32-wasi.so
suppress_build_script_link_lines=true
""")
    linker = settings / "rust-linker.sh"
    linker.write_text(f'#!/bin/sh\nexec {" ".join(compiler(work, "clang++"))} "$@"\n')
    linker.chmod(0o755)
    return {
        "PYO3_CONFIG_FILE": str(settings / "pyo3.txt"),
        "RUSTUP_TOOLCHAIN": "stable",
        "CARGO_BUILD_TARGET": RUST_TARGET,
        "CARGO_TARGET_WASM32_WASIP1_LINKER": str(linker),
        # Rust's own library for this target cannot be a part of a shared library, so it is compiled with the package.
        "RUSTC_BOOTSTRAP": "1",
        "CARGO_UNSTABLE_BUILD_STD": "std,panic_abort",
        "RUSTFLAGS": "-C relocation-model=pic -C panic=abort --cfg tokio_unstable "
        "-Z unstable-options -C linker-flavor=wasm-lld-cc -C link-self-contained=no",
        # C++ inside of Rust: the linker above adds the library.
        "CXXSTDLIB": "",
    }


def main(work, package, packages, *options):
    work = pathlib.Path(work).resolve()
    settings = work / "extensions"
    write_settings(work, settings)
    exceptions = ["-fvisibility=hidden", "-I/include/python3.14", "-c", HERE / "exceptions.c", "-o"]
    subprocess.run([*compiler(work, "clang"), *exceptions, settings / "exceptions.o"], check=True)
    with tempfile.TemporaryDirectory() as temporary:
        folders = [pathlib.Path(temporary, name) for name in ("source", "tools", "wheels")]
        source = source_of(package, folders[0])
        project = source / "pyproject.toml"
        build = tomllib.loads(project.read_text()).get("build-system", {}) if project.exists() else {}
        # The tools of the build run on this computer, so pip must not take them for the interpreter's.
        subprocess.run([sys.executable, "-m", "venv", folders[1]], check=True)
        pip = [folders[1] / "bin" / "python", "-m", "pip", "--quiet", "--disable-pip-version-check"]
        subprocess.run([*pip, "install", "wheel", "ninja", *build.get("requires", ["setuptools"])], check=True)
        cc, cxx = (" ".join(compiler(work, name)) for name in ("clang", "clang++"))
        environment = {
            **os.environ,
            "PATH": f"{folders[1]}/bin{os.pathsep}{os.environ['PATH']}",
            "CC": cc,
            "CXX": cxx,
            "LDSHARED": f"{cc} -shared",
            "LDCXXSHARED": f"{cxx} -shared",
            "AR": f"{work}/wasi-sdk/bin/llvm-ar",
            "CFLAGS": "",
            "CXXFLAGS": "",
            "LDFLAGS": "",
            "_PYTHON_SYSCONFIGDATA_PATH": str(settings),
            "_PYTHON_SYSCONFIGDATA_NAME": SYSCONFIG,
            "_PYTHON_HOST_PLATFORM": "wasi-wasm32",
            **rust_environment(work, settings),
        }
        if build.get("build-backend") == "mesonpy":
            environment.update(CC="", CXX="")
            options = (f"-Csetup-args=--cross-file={settings}/meson.ini", *options)
        for lock in source.rglob("Cargo.lock"):
            # Older versions of `libc` lack a type that the interface to Python needs.
            subprocess.run(["cargo", "update", "--quiet", "libc"], cwd=lock.parent, env=environment, check=True)
        wheel = [*pip, "wheel", "--no-build-isolation", "--no-deps", "--no-cache-dir", "--wheel-dir", folders[2]]
        subprocess.run([*wheel, *options, source], env=environment, check=True)
        with zipfile.ZipFile(next(folders[2].iterdir())) as archive:
            archive.extractall(packages)


main(*sys.argv[1:])
