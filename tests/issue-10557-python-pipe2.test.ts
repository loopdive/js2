// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10557 pipe creation flags", { timeout: 60_000 }, () => {
  it("creates both ends nonblocking and shares status only with duplicates of the same end", async () => {
    const lines = await linesOf(`import errno, os
r, w = os.pipe2(os.O_NONBLOCK | os.O_CLOEXEC)
other = os.dup(r)
assert not any(map(os.get_inheritable, (r, w, other)))
assert not any(map(os.get_blocking, (r, w, other)))
try:
    os.read(other, 1)
except BlockingIOError as exc:
    assert exc.errno == errno.EAGAIN
else:
    raise AssertionError('empty read')
data = b'x' * 4096
total = 0
while total < 2**20:
    try:
        total += os.write(w, data)
    except BlockingIOError as exc:
        assert exc.errno == errno.EAGAIN
        break
else:
    raise AssertionError('expected backpressure')
assert total and os.read(r, total) == b'x' * total
os.set_blocking(other, True)
print(os.get_blocking(r), os.get_blocking(w))
os.close(w)
print(os.read(r, 1))
os.close(other)
os.close(r)`);
    expect(lines).toEqual(["True False", "b''"]);
  });

  it("rejects unsupported flags before reserving either fd and preserves ordinary pipes", async () => {
    const lines = await linesOf(`import os, errno
expected = os.pipe()
for fd in expected:
    os.close(fd)
for flags in (-1, os.O_APPEND):
    try:
        os.pipe2(flags)
    except OSError as exc:
        assert exc.errno == errno.EINVAL
    else:
        raise AssertionError(flags)
pair = os.pipe2(0)
assert pair == expected
for r, w in (pair, os.pipe()):
    assert os.get_blocking(r) and os.get_blocking(w)
    assert not os.get_inheritable(r) and not os.get_inheritable(w)
    assert os.write(w, b'ok') == 2
    os.close(w)
    print(os.read(r, 2), os.read(r, 1))
    os.close(r)`);
    expect(lines).toEqual(["b'ok' b''", "b'ok' b''"]);
  });

  it("exports the original and extended C entry points", () => {
    const binary = readFileSync("third_party/cpython/interpreter.wasm");
    const names = WebAssembly.Module.exports(new WebAssembly.Module(binary))
      .filter(({ kind }) => kind === "function")
      .map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["pipe", "pipe2"]));
  });
});
