// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

describe("#10438 CPython subinterpreters", { timeout: 60_000 }, () => {
  it("isolates module state, propagates an exception and resumes the same interpreter", async () => {
    const program = `import sys
from concurrent import interpreters

def make_closure(value):
    return lambda: value

main = interpreters.get_main()
other = interpreters.create()
try:
    other.prepare_main(secret=37)
    other.exec('import sys; sys.is_child = True; secret += 2')
    try:
        other.call(make_closure(7))
    except interpreters.NotShareableError:
        print("rejected closure")
    print(other.call(eval, 'secret + 3'), 'secret' in globals(), hasattr(sys, 'is_child'))
    try:
        other.exec("raise ValueError('child')")
    except interpreters.ExecutionFailed as error:
        print(error.excinfo.type.__name__, error.excinfo.msg)
    print(other.call(eval, 'secret + 1'), interpreters.get_current() == main)
finally:
    other.close()
print(interpreters.list_all() == [main])
try:
    other.exec('pass')
except interpreters.InterpreterNotFoundError:
    print('closed')`;
    expect(await linesOf(program)).toEqual([
      "rejected closure",
      "42 False False",
      "ValueError child",
      "40 True",
      "True",
      "closed",
    ]);
  });

  it("copies mutable values through a bounded queue and marks items whose sender has closed", async () => {
    const program = `from concurrent import interpreters
from concurrent.interpreters import _queues

other = interpreters.create()
queue = interpreters.create_queue(maxsize=1)
try:
    other.prepare_main(queue=queue)
    payload = {'values': [1, 2]}
    queue.put_nowait(payload)
    try:
        queue.put_nowait(0)
    except interpreters.QueueFull:
        print('full')
    other.exec('item = queue.get_nowait(); item["values"].append(3); queue.put_nowait(item)')
    print(payload['values'], queue.get_nowait()['values'])
    try:
        queue.get_nowait()
    except interpreters.QueueEmpty:
        print('empty')
    other.exec('queue.put_nowait("last")')
finally:
    other.close()
print(queue.get_nowait() is _queues.UNBOUND)`;
    expect(await linesOf(program)).toEqual(["full", "[1, 2] [1, 2, 3]", "empty", "True"]);
  });

  it("exchanges bytes over a nonblocking channel and releases its ID", async () => {
    const program = `import _interpchannels as channels
from concurrent import interpreters
from concurrent.interpreters import _crossinterp

channel = channels.create(*_crossinterp.serialize_unbound(_crossinterp.UNBOUND))
other = interpreters.create()
try:
    channels.send(channel, b'hello', blocking=False)
    other.prepare_main(channel=channel)
    other.exec("""
import _interpchannels as channels
data, _ = channels.recv(channel)
channels.send(channel, data.upper(), blocking=False)
""")
    print(channels.recv(channel))
finally:
    other.close()
    channels.destroy(channel)
try:
    channels.recv(channel)
except channels.ChannelNotFoundError:
    print('destroyed')`;
    expect(await linesOf(program)).toEqual(["(b'HELLO', None)", "destroyed"]);
  });
});
