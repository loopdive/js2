// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const check = async (body: string) => {
  const lines = await linesOf(`import errno, fcntl as fc, os, struct
from contextlib import contextmanager

@contextmanager
def fails(code):
    try:
        yield
    except OSError as exc:
        assert exc.errno == code, (exc.errno, code)
    else:
        raise AssertionError(code)

${body}
print("ok")`);
  expect(lines).toEqual(["ok"]);
};

describe("#10560 CPython file control", { timeout: 60_000 }, () => {
  it("allocates the lowest free number at the limit and shares status and position", async () => {
    await check(`with open("/tmp/a", "w+b", buffering=0) as f:
    f.write(b"abc")
    a = fc.fcntl(f, fc.F_DUPFD, 40)
    b = fc.fcntl(f, fc.F_DUPFD_CLOEXEC, 40)
    assert (a, b) == (40, 41)
    os.lseek(b, 1, 0)
    assert os.read(a, 1) == b"b" and f.tell() == 2
    assert fc.fcntl(b, fc.F_GETFD) & fc.FD_CLOEXEC
    fc.fcntl(a, fc.F_SETFL, os.O_NONBLOCK)
    assert fc.fcntl(f, fc.F_GETFL) & os.O_NONBLOCK
    os.close(a)
    for code in (fc.F_GETFD, fc.F_SETFD, fc.F_DUPFD, fc.F_GETFL):
        with fails(errno.EBADF):
            fc.fcntl(a, code)
    with fails(errno.EINVAL):
        fc.fcntl(b, fc.F_DUPFD, -1)
    os.close(b)`);
  });

  it("owns flock across hard links, upgrades, duplicates and final replacement", async () => {
    await check(`a = os.open("/tmp/a", os.O_CREAT | os.O_RDWR)
os.link("/tmp/a", "/tmp/b")
b = os.open("/tmp/b", os.O_RDONLY)
c = os.dup(a)
fc.flock(a, fc.LOCK_SH)
fc.flock(b, fc.LOCK_SH)
with fails(errno.EAGAIN):
    fc.flock(a, fc.LOCK_EX | fc.LOCK_NB)
fc.flock(b, fc.LOCK_EX | fc.LOCK_NB)
with fails(errno.EAGAIN):
    fc.flock(c, fc.LOCK_SH | fc.LOCK_NB)
fc.flock(b, fc.LOCK_UN)
fc.flock(c, fc.LOCK_EX)
os.close(c)
with fails(errno.EDEADLK):
    fc.flock(b, fc.LOCK_SH)
with fails(errno.EAGAIN):
    fc.flock(b, fc.LOCK_SH | fc.LOCK_NB)
os.dup2(b, a)
fc.flock(b, fc.LOCK_EX | fc.LOCK_NB)
fc.flock(a, fc.LOCK_UN)
os.close(a)
os.close(b)`);
  });

  it("checks access, record layout, bounds and the single process owner", async () => {
    await check(`with open("/tmp/a", "w+b") as f:
    for fmt in ("hhllhh", "hhqqi"):
        record = struct.pack(fmt, fc.F_WRLCK, os.SEEK_SET, 2, -2, 0, *([0] if fmt.endswith("hh") else []))
        assert fc.fcntl(f, fc.F_SETLK, record) == record
        answer = fc.fcntl(f, fc.F_GETLK, record)
        assert struct.unpack_from("h", answer)[0] == fc.F_UNLCK
        assert answer[2:] == record[2:]
    with fails(errno.EINVAL):
        fc.lockf(f, fc.LOCK_EX, 2, -1)
    with fails(errno.EINVAL):
        fc.lockf(f, fc.LOCK_EX, -3, 2)
    with fails(errno.EINVAL):
        fc.fcntl(f, fc.F_GETLK, b"abc")
    with fails(errno.EINVAL):
        fc.fcntl(f, fc.F_SETLK, 5)
with open("/tmp/a", "rb") as f:
    with fails(errno.EBADF):
        fc.lockf(f, fc.LOCK_EX)
    fc.lockf(f, fc.LOCK_SH)
    fc.lockf(f, fc.LOCK_UN)`);
  });

  it("reports the first queued datagram and leaves subsequent packets intact", async () => {
    await check(`import socket
def waiting(sock):
    return struct.unpack("i", fc.ioctl(sock, 1, bytes(4)))[0]
with socket.socket(type=socket.SOCK_DGRAM) as r, socket.socket(type=socket.SOCK_DGRAM) as w:
    r.bind(("127.0.0.1", 0))
    assert waiting(r) == 0
    for message in (b"hi", b"there"):
        w.sendto(message, r.getsockname())
    assert waiting(r) == 2 and r.recvfrom(5)[0] == b"hi"
    assert waiting(r) == 5 and r.recvfrom(5)[0] == b"there"
    assert waiting(r) == 0`);
  });

  it("applies capacity and ioctl to the same live pipe without interpreting integer pointers", async () => {
    await check(`import select
r, w = os.pipe()
assert fc.fcntl(w, fc.F_SETPIPE_SZ, 4097) == 8192
assert fc.fcntl(r, fc.F_GETPIPE_SZ) == 8192
assert fc.ioctl(w, 2, struct.pack("i", 1)) == struct.pack("i", 1)
assert not os.get_blocking(w)
assert os.write(w, b"a" * 10000) == 8192
assert select.select([], [w], [], 0)[1] == []
with fails(errno.EAGAIN):
    os.write(w, b"x")
with fails(errno.EBUSY):
    fc.fcntl(r, fc.F_SETPIPE_SZ, 4096)
n = bytearray(4)
assert fc.ioctl(r, 1, n) == 0 and struct.unpack("i", n) == (8192,)
for arg in (1, b"", bytearray(3)):
    with fails(errno.EINVAL):
        fc.ioctl(r, 1, arg)
assert fc.fcntl(r, fc.F_SETPIPE_SZ, 65536) == 65536
assert select.select([], [w], [], 0)[1] == [w]
assert os.read(r, 8192) == b"a" * 8192
assert os.write(w, b"b" * 57000) == 57000
assert os.read(r, 55000) == b"b" * 55000
assert os.write(w, b"c" * 2000) == 2000
assert fc.fcntl(w, fc.F_SETPIPE_SZ, 4096) == 4096
assert os.read(r, 4096) == b"b" * 2000 + b"c" * 2000
os.close(w)
os.close(r)`);
  });
});
