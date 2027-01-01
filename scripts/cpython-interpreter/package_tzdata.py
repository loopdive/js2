# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"""Package the Python project's unmodified tzdata wheel for zoneinfo."""

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

# The older release matches CPython 3.14.6's frozen IANA 2020a fixtures.
RELEASES = {
    "2026.6": (
        "https://files.pythonhosted.org/packages/0a/66/9a06c2227fedfd4919f0eaaa8b94377d9730882a7e4f95823c9a331ab5e1/tzdata-2026.6-py2.py3-none-any.whl",
        "0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec",
    ),
    "2020.1": (
        "https://files.pythonhosted.org/packages/d4/57/e5b93f8789683126aa9e52682a66e01a81e3bf80573896e19886751c0d22/tzdata-2020.1-py2.py3-none-any.whl",
        "02aa27fe896fbd4d3b530fa1c8a28602dfd890b0c1c8710f3911167c18d4b7ba",
    ),
}


def wheel(work):
    version = os.environ.get("JS2_TZDATA_VERSION", "2026.6")
    if version not in RELEASES:
        raise SystemExit(f"Unknown tzdata version {version!r}. Choose from {', '.join(RELEASES)}")
    url, digest = RELEASES[version]
    path = work / url.rsplit("/", 1)[1]
    cached = path.is_file()
    data = path.read_bytes() if cached else subprocess.check_output(["curl", "-fsSL", url])
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"Checksum mismatch: {path}")
    if not cached:
        path.write_bytes(data)
    return zipfile.ZipFile(io.BytesIO(data))


def system_zones(files, zic):
    """Compile both TZif tables from the pinned rules. The wheel ships slim files."""
    prefix = "tzdata/zoneinfo/"
    with tempfile.TemporaryDirectory() as tmp:
        rules = Path(tmp) / "tzdata.zi"
        rules.write_bytes(files[prefix + rules.name].encode("utf-8"))
        output = Path(tmp) / "zoneinfo"
        subprocess.run([zic, "-b", "fat", "-d", output, rules], check=True)
        for name, data in files.items():
            if not name.startswith(prefix) or name.endswith(("/", ".py")):
                continue
            key = name.removeprefix(prefix)
            if isinstance(data, list):
                data = (output / key).read_bytes()
                if not data.startswith(b"TZif"):
                    raise ValueError(f"Invalid system time zone {key}")
                data = list(data)
            yield "usr/share/zoneinfo/" + key, data


def contents(archive):
    # Keep text as text and TZif transition tables as bytes. Include the
    # distribution metadata and licenses alongside the importable package.
    for name in sorted(archive.namelist()):
        data = archive.read(name)
        yield name, list(data) if data.startswith(b"TZif") else data.decode("utf-8")


if __name__ == "__main__":
    with wheel(Path(sys.argv[1])) as archive:
        library = dict(contents(archive))
        library.update(dict(system_zones(library, sys.argv[2])))
        json.dump(library, sys.stdout, separators=(",", ":"))
