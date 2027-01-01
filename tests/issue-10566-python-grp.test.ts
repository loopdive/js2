// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10566 private guest groups", { timeout: 60_000 }, () => {
  it("uses the original grp binding for lookup, unknown groups and enumeration", async () => {
    const lines = await linesOf(`import grp, os, sys, sysconfig
assert "grp" in sys.builtin_module_names
for name in ("GETGID", "GETEGID", "GETGRENT", "GETGRGID", "GRP_H"):
    assert sysconfig.get_config_var("HAVE_" + name) == 1, name
assert os.getgid() == os.getegid() == 1000
assert not hasattr(os, "getuid")
groups = grp.getgrall()
assert [(g.gr_gid, g.gr_name) for g in groups] == [(0, "root"), (1000, "guest")]
for g in groups:
    assert isinstance(g, grp.struct_group)
    assert grp.getgrnam(g.gr_name) == g == grp.getgrgid(g.gr_gid)
    assert g.gr_mem == []
groups[-1].gr_mem.append("local")
assert grp.getgrgid(os.getgid()).gr_mem == []
for lookup, arg in ((grp.getgrnam, "unknown"), (grp.getgrgid, 999)):
    try:
        lookup(arg)
    except KeyError:
        pass
    else:
        raise AssertionError(arg)
print([g.gr_name for g in grp.getgrall()])`);
    expect(lines).toEqual(["['root', 'guest']"]);
  });

  it("keeps ownership on paths, descriptors, hard links and read-only packages consistent", async () => {
    const lines = await linesOf(`import grp, os
from pathlib import Path
p = Path("/tmp/item")
p.write_bytes(b"data")
q = Path("/tmp/other")
os.link(p, q)
with q.open("rb") as f:
    q.unlink()
    assert p.stat().st_gid == p.lstat().st_gid == os.fstat(f.fileno()).st_gid == os.getegid()
    os.chmod(p, 0o400)
    assert p.group() == "guest"
    p.unlink()
    assert os.fstat(f.fileno()).st_gid == os.getegid()
assert Path("/tmp").group() == "guest"
source = Path("/program/main.py")
with source.open("rb") as f:
    assert source.stat().st_gid == os.fstat(f.fileno()).st_gid == 0
link = Path("/tmp/source")
link.symlink_to(source)
assert link.lstat().st_gid == os.getegid() and link.stat().st_gid == 0
with link.open("rb") as f:
    assert os.fstat(f.fileno()).st_gid == 0
print(source.group())`);
    expect(lines).toEqual(["root"]);
  });

  it("reports the effective group on both pipe endpoints and sockets", async () => {
    const lines = await linesOf(`import grp, os, socket
r, w = os.pipe()
with socket.socket() as sock:
    print([grp.getgrgid(os.fstat(fd).st_gid).gr_name for fd in (r, w, sock.fileno())])
os.close(r)
os.close(w)`);
    expect(lines).toEqual(["['guest', 'guest', 'guest']"]);
  });
});
