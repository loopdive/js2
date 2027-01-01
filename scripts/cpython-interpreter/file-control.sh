#!/usr/bin/env bash
# Sourced by build.sh. Adapt only the checked calls in the pinned CPython module.
# Pass the real buffer lengths to the guest. The upstream variadic ABI
# cannot distinguish a Python integer from a pointer on wasm32.
python3.14 - "$source/Modules/fcntlmodule.c" "$stage/fcntlmodule.c" <<'PY'
from pathlib import Path
import sys
text = Path(sys.argv[1]).read_text()
for call, adapter, count in (
    ("fcntl(fd, code, (int)int_arg)", "js2_control_int(fd, code, (int)int_arg)", 1),
    ("fcntl(fd, code, buf)", "js2_control_buffer(fd, code, buf, len)", 1),
    ("fcntl(fd, (code & LOCK_NB)", "js2_record_lock(fd, (code & LOCK_NB)", 2),
    ("ioctl(fd, code, int_arg)", "js2_ioctl(fd, code, NULL, 0)", 1),
    ("ioctl(fd, code, ptr)", "js2_ioctl(fd, code, ptr, len)", 1),
    ("ioctl(fd, code, buf)", "js2_ioctl(fd, code, buf, len)", 1),
):
    if text.count(call) != count:
        raise SystemExit(f"Unexpected CPython file control call: {call}")
    text = text.replace(call, adapter)
Path(sys.argv[2]).write_text(text)
PY
compile "$stage/fcntlmodule.c" -- "${python[@]}" -I"$source/Modules" -include "$here/file-control.h" -DHAVE_FLOCK=1
