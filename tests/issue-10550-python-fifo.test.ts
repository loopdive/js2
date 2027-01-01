// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const setup = `import errno, os, stat
def check(code, fn, *args, **kw):
    try:
        fn(*args, **kw)
    except OSError as err:
        assert err.errno == code, (err, code)
    else:
        raise AssertionError((fn, args))
p = "/tmp/channel"
read = os.O_RDONLY | os.O_NONBLOCK
write = os.O_WRONLY | os.O_NONBLOCK
`;

describe("#10550 named guest pipes", () => {
  it("uses the usual creation mask, directory descriptor and link rules", async () => {
    const lines = await linesOf(
      setup +
        `
os.umask(0o027)
d = os.open("/tmp", os.O_RDONLY)
os.mkfifo("channel", 0o777, dir_fd=d)
s = os.stat(p)
print(stat.filemode(s.st_mode), s.st_nlink, os.mkfifo in os.supports_dir_fd)
os.symlink(p, p+"-alias")
check(errno.EEXIST, os.mkfifo, p+"-alias")
check(errno.EEXIST, os.mkfifo, p)
check(errno.ENOENT, os.mkfifo, "/tmp/missing/name")
check(errno.EROFS, os.mkfifo, "/python/ro")
check(errno.EBADF, os.mkfifo, "x", dir_fd=-7)
r = os.open(p+"-alias", read)
os.fchmod(r, 0o600)
print(os.path.samestat(s, os.fstat(r)), stat.filemode(os.lstat(p).st_mode))
check(errno.ESPIPE, os.lseek, r, 0, 0)
check(errno.EBADF, os.write, r, b"wrong end")
os.close(r)
os.close(d)`,
    );
    expect(lines).toEqual(["prwxr-x--- 1 True", "True prw-------"]);
  }, 30000);

  it("shares the stream across links and duplicates, but not a replacement name", async () => {
    const lines = await linesOf(
      setup +
        `
os.mkfifo(p)
check(errno.ENXIO, os.open, p, write)
r = os.open(p, read)
assert os.read(r, 1) == b""
os.link(p, p+"-link")
w = os.open(p+"-link", write)
w2 = os.dup(w)
os.close(w)
check(errno.EAGAIN, os.read, r, 1)
os.unlink(p)
os.unlink(p+"-link")
os.mkfifo(p)
check(errno.ENXIO, os.open, p, write)
assert os.write(w2, b"hello") == 5
print(os.read(r, 9), os.fstat(r).st_nlink)
os.close(r)
check(errno.EPIPE, os.write, w2, b"closed")
os.close(w2)
print(os.stat(p).st_size)`,
    );
    expect(lines).toEqual(["b'hello' 0", "0"]);
  }, 30000);

  it("shares capacity between FIFO peers and resets it after the last close", async () => {
    const lines = await linesOf(
      setup +
        `
import fcntl
os.mkfifo(p)
r, w = os.open(p, read), os.open(p, write)
assert fcntl.fcntl(r, fcntl.F_GETPIPE_SZ) == 65536
assert fcntl.fcntl(w, fcntl.F_SETPIPE_SZ, 4096) == 4096
assert fcntl.fcntl(r, fcntl.F_GETPIPE_SZ) == 4096
assert os.write(w, b"a" * 8192) == 4096
check(errno.EAGAIN, os.write, w, b"b")
assert os.read(r, 4096) == b"a" * 4096
os.close(w)
os.close(r)
fd = os.open(p, read)
print(fcntl.fcntl(fd, fcntl.F_GETPIPE_SZ))
os.close(fd)`,
    );
    expect(lines).toEqual(["65536"]);
  }, 30000);

  it("tracks independent opens and discards buffered data on the last close", async () => {
    const lines = await linesOf(
      setup +
        `
os.mkfifo(p)
a, b = os.open(p, read), os.open(p, read)
w1, w2 = os.open(p, write), os.open(p, write)
os.close(a)
os.close(w1)
os.write(w2, b"ok")
print(os.read(b, 2))
check(errno.EAGAIN, os.read, b, 1)
os.close(w2)
print(os.read(b, 1))
os.close(b)
pair = os.open(p, os.O_RDWR)
os.write(pair, b"drop me")
os.close(pair)
r = os.open(p, read)
print(os.read(r, 10))
os.close(r)
check(errno.EDEADLK, os.open, p, os.O_RDONLY)
check(errno.ENXIO, os.open, p, write)`,
    );
    expect(lines).toEqual(["b'ok'", "b''", "b''"]);
  }, 30000);
});
