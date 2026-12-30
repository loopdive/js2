// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { PYTHON_IMPORTS } from "../src/runtime/python-run.js";
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

const start = `import os, stat, errno
def check_error(code, fn, *args):
    try:
        fn(*args)
    except OSError as exc:
        if exc.errno != code: raise
    else:
        raise AssertionError((code, fn))
`;

describe("#10403 guest pipes", { timeout: 60_000 }, () => {
  it("shares one nonseekable FIFO across duplicates and drains it before EOF", async () => {
    const program =
      start +
      `
r, w = os.pipe()
r2, w2 = os.dup(r), os.dup(w)
print(stat.S_ISFIFO(os.fstat(r).st_mode), os.path.sameopenfile(r, w2))
print(os.get_inheritable(r), os.get_inheritable(w))
check_error(errno.EBADF, os.write, r, b'x')
check_error(errno.EBADF, os.read, w, 1)
check_error(errno.ESPIPE, os.lseek, r, 0, 0)
check_error(errno.ESPIPE, os.pread, r, 1, 0)
check_error(errno.ESPIPE, os.pwrite, w, b'x', 0)
check_error(errno.EINVAL, os.ftruncate, w, 0)
check_error(errno.EINVAL, os.fsync, w)
check_error(errno.EINVAL, os.fdatasync, w)
check_error(errno.ESPIPE, os.posix_fadvise, r, 0, 1, 0)
closed = os.dup(r)
os.close(closed)
for invalid in (-42, closed, 256):
    check_error(errno.EBADF, os.posix_fadvise, invalid, 0, 0, os.POSIX_FADV_WILLNEED)
    if invalid >= 0:
        check_error(errno.EBADF, os.fsync, invalid)
    else:
        try: os.fsync(invalid)
        except ValueError: pass
        else: raise AssertionError("fsync requires a non-negative descriptor")
    check_error(errno.EBADF, os.fstat, invalid)
print(os.write(w, b'hello'), os.read(r2, 2))
os.close(w)
os.close(r2)
print(os.write(w2, b' world'))
os.close(w2)
with os.fdopen(r, 'rb', buffering=0) as f:
    print(f.seekable(), f.read(12), f.read(1))`;
    expect(await linesOf(program)).toEqual(["True True", "False False", "5 b'he'", "6", "False b'llo world' b''"]);
  });

  it("handles nonblocking reads, short writes, atomic writes and ring wraparound", async () => {
    const program =
      start +
      `
r, w = os.pipe()
r2 = os.dup(r)
print(os.get_blocking(r), os.read(r, 0))
check_error(errno.EDEADLK, os.read, r, 1)
os.set_blocking(r2, False)
print(os.get_blocking(r), os.get_blocking(w))
os.set_blocking(w, False)
check_error(errno.EAGAIN, os.read, r, 1)
data = bytes(range(251)) * 300
n = os.write(w, data)
print(n, os.write(w, b''))
check_error(errno.EAGAIN, os.write, w, b'x')
print(os.read(r, 4095) == data[:4095])
check_error(errno.EAGAIN, os.write, w, b'x' * 4096)
print(os.write(w, data), os.read(r2, n) == data[4095:n] + data[:4095])
print(os.write(w, data[:17]), os.read(r, 20) == data[:17])
os.close(w)
print(os.read(r2, 20))
os.close(r)
os.close(r2)`;
    expect(await linesOf(program)).toEqual([
      "True b''",
      "False True",
      "65536 0",
      "True",
      "4095 True",
      "17 True",
      "b''",
    ]);
  });

  it("releases the overwritten end on dup2 and keeps other pipes independent", async () => {
    const program =
      start +
      `
r, w = os.pipe()
a, b = os.pipe()
print(os.path.sameopenfile(r, a))
os.write(w, b'one')
os.write(b, b'two')
os.dup2(r, a)
os.close(r)
check_error(errno.EPIPE, os.write, b, b'missing')
print(os.write(b, b''), os.read(a, 20))
os.dup2(b, w)
print(os.read(a, 1))
for fd in (a, b, w): os.close(fd)`;
    expect(await linesOf(program)).toEqual(["False", "0 b'one'", "b''"]);
  });

  it("leaves a single free descriptor available when pipe creation fails", async () => {
    const program =
      start +
      `
r, w = os.pipe()
copies = []
while True:
    try: copies.append(os.dup(r))
    except OSError as exc:
        if exc.errno != errno.EMFILE: raise
        break
slot = copies.pop()
os.close(slot)
check_error(errno.EMFILE, os.pipe)
print(os.dup(w) == slot)
os.close(slot)
for fd in copies: os.close(fd)
os.close(r)
os.close(w)
a, b = os.pipe()
print((a, b) == (r, w))
os.close(a)
os.close(b)`;
    expect(await linesOf(program)).toEqual(["True", "True"]);
  });

  it("transfers multiple buffers in one call and leaves positional file offsets unchanged", async () => {
    const program =
      start +
      `
r, w = os.pipe()
a, b = bytearray(2), bytearray(5)
check_error(errno.EINVAL, os.writev, w, [b'x'] * 1025)
check_error(errno.EINVAL, os.readv, r, [a] * 1025)
print(os.writev(w, [b'ab', b'', b'cdef']), os.readv(r, [a, b]), a, b.hex())
check_error(errno.ESPIPE, os.preadv, r, [a], 0)
check_error(errno.ESPIPE, os.pwritev, w, [b'abc'], 0)
os.set_blocking(w, False)
os.write(w, b'a' * 65533)
check_error(errno.EAGAIN, os.writev, w, [b'12', b'34'])
os.close(w)
print(len(os.read(r, 65536)))
os.close(r)
fd = os.open('/tmp/vector', os.O_RDWR | os.O_CREAT)
os.pwritev(fd, [b'abc', b'def', b'g'], 2)
print(os.preadv(fd, [a, b], 2), a, b, os.lseek(fd, 0, os.SEEK_CUR))
os.close(fd)`;
    expect(await linesOf(program)).toEqual([
      "6 6 bytearray(b'ab') 6364656600",
      "65533",
      "7 bytearray(b'ab') bytearray(b'cdefg') 0",
    ]);
  });

  it("reports available space, queued bytes and a hangup through wasi-libc poll", () => {
    const binary = readFileSync(new URL("../third_party/cpython/interpreter.wasm", import.meta.url));
    const guest = new WebAssembly.Instance(new WebAssembly.Module(binary), PYTHON_IMPORTS).exports as {
      memory: WebAssembly.Memory;
      _initialize(): void;
      malloc(size: number): number;
      pipe(pair: number): number;
      poll(list: number, count: number, timeout: number): number;
      read(fd: number, addr: number, size: number): number;
      write(fd: number, addr: number, size: number): number;
      close(fd: number): number;
    };
    guest._initialize();
    const pair = guest.malloc(32);
    expect(guest.pipe(pair)).toBe(0);
    const data = new DataView(guest.memory.buffer, pair, 32);
    const r = data.getInt32(0, true);
    const w = data.getInt32(4, true);
    // WASI SDK's struct pollfd has an int and two shorts.
    const input = 1,
      output = 2,
      hangup = 0x2000,
      invalid = 0x4000;
    function poll(fd: number, mode: number) {
      data.setInt32(8, fd, true);
      data.setInt16(12, mode, true);
      data.setInt16(14, 0, true);
      const n = guest.poll(pair + 8, 1, 0);
      return [n, data.getInt16(14, true)];
    }
    expect(poll(r, input)).toEqual([0, 0]);
    expect(poll(w, output)).toEqual([1, output]);
    expect(guest.write(w, pair, 1)).toBe(1);
    expect(poll(r, input)).toEqual([1, input]);
    expect(guest.close(w)).toBe(0);
    expect(poll(r, input)).toEqual([1, input | hangup]);
    expect(guest.read(r, pair, 1)).toBe(1);
    // wasi-libc includes POLLIN for EOF because the next read completes immediately.
    expect(poll(r, input)).toEqual([1, input | hangup]);
    expect(guest.read(r, pair, 1)).toBe(0);
    expect(guest.close(r)).toBe(0);
    expect(poll(r, input)).toEqual([1, invalid]);
  });
});
