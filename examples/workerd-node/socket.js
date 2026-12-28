// WASI Preview 1 for one connection at a time. The guest discovers the
// listener after the standard streams, then accepts exactly one client.
const LISTENER = 3;
const CLIENT = 4;
const AGAIN = 6;
const BADF = 8;
const SOCKET_STREAM = 6;
const READ = 1;
const CLOCK = 0;
const MONOTONIC = 1;
const MILLISECOND = 1_000_000n;

export function createServer(module, makeParser) {
  // Check out an instance for the full exchange, even when fd_read waits
  // for an upload. A concurrent request never sees a running instance.
  let idle;
  return async (io, fresh = false) => {
    const run = fresh || !idle ? instantiate(module, makeParser) : idle;
    idle = undefined;
    await run(io);
    if (!fresh) idle = run;
  };
}

function instantiate(module, makeParser) {
  const parser = makeParser?.();
  let client;
  let calls = 0;
  const wasi = socket(
    () => new DataView(instance.exports.memory.buffer),
    () => client,
  );
  // js2 declares file operations even when unused. Trap on actual use.
  for (const { name } of WebAssembly.Module.imports(module)) {
    wasi[name] ??= () => {
      throw new Error(`Unsupported WASI call: ${name}`);
    };
  }
  const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi });
  const first = WebAssembly.promising(instance.exports._start);
  const next = WebAssembly.promising(instance.exports.serve);
  return async (io) => {
    parser?.reset();
    client = { parser, io, calls: ++calls, accepted: false, polls: 0, waited: 0n, closed: false };
    try {
      await (calls === 1 ? first : next)();
      parser?.finish();
      if (!client.closed) throw new Error("Server returned before closing the connection");
    } finally {
      client = undefined;
    }
  };
}

function socket(view, current) {
  let elapsed = 0n;
  const start = BigInt(Date.now()) * MILLISECOND;
  const report = (at, value) => {
    view().setUint32(at, value, true);
    return 0;
  };
  const empty = (count, size) => {
    report(count, 0);
    return report(size, 0);
  };

  return {
    random_get(ptr, size) {
      const area = new Uint8Array(view().buffer, ptr, size);
      for (let i = 0; i < size; i += 65536) crypto.getRandomValues(area.subarray(i, i + 65536));
      return 0;
    },
    args_sizes_get: empty,
    environ_sizes_get: empty,
    args_get: () => 0,
    environ_get: () => 0,
    clock_time_get(id, precision, out) {
      view().setBigUint64(out, id === MONOTONIC ? elapsed : start + elapsed, true);
      return 0;
    },
    proc_exit(code) {
      throw new Error(`Server exited with code ${code}`);
    },
    fd_fdstat_get(fd, out) {
      if (fd !== LISTENER) return BADF;
      new Uint8Array(view().buffer, out, 24).fill(0)[0] = SOCKET_STREAM;
      return 0;
    },
    sock_accept(fd, flags, out) {
      if (fd !== LISTENER) return BADF;
      if (current().accepted) return AGAIN;
      current().accepted = true;
      return report(out, CLIENT);
    },
    poll_oneoff(subscriptions, events, count, size) {
      const client = current();
      if (++client.polls > 256) throw new Error("Socket poll limit exceeded");
      const memory = view();
      const ready = readyEvent(memory, subscriptions, count, client.accepted ? CLIENT : LISTENER);
      if (memory.getUint8(ready + 8) === CLOCK) {
        // Advance the scheduler's short relative sleeps without blocking workerd.
        const delay = memory.getBigUint64(ready + 24, true);
        elapsed += delay;
        client.waited += delay;
        if (client.waited > 100n * MILLISECOND) throw new Error("Virtual time limit exceeded");
      }
      new Uint8Array(memory.buffer, events, 32).fill(0);
      memory.setBigUint64(events, memory.getBigUint64(ready, true), true);
      memory.setUint8(events + 10, memory.getUint8(ready + 8));
      return report(size, 1);
    },
    fd_read: new WebAssembly.Suspending(async (fd, vector, count, size) => {
      const client = current();
      if (fd === client.parser?.fd) return report(size, client.parser.read(firstBuffer(view(), vector, count)));
      if (fd !== CLIENT || !client.accepted) return BADF;
      const bytes = await client.io.read(firstBuffer(view(), vector, count));
      if (bytes > 0) client.polls = 0;
      return report(size, bytes);
    }),
    fd_write(fd, vector, count, size) {
      const { parser } = current();
      if (fd === parser?.fd) {
        const bytes = firstBuffer(view(), vector, count);
        parser.write(bytes);
        return report(size, bytes.length);
      }
      if (fd !== 1 && fd !== 2 && !(fd === CLIENT && current().accepted)) return BADF;
      const bytes = firstBuffer(view(), vector, count);
      if (fd === CLIENT) current().io.write(bytes.slice(), current().calls);
      else console.log(new TextDecoder().decode(bytes));
      return report(size, bytes.length);
    },
    fd_close(fd) {
      if (fd !== CLIENT || !current().accepted) return BADF;
      current().closed = true;
      return 0;
    },
    sock_shutdown: (fd) => (fd === CLIENT && current().accepted ? 0 : BADF),
  };
}

// A Preview 1 subscription is 48 bytes: user data, event type, then the
// clock or descriptor. The socket binding puts a relative monotonic timeout
// last. Node can still watch the listener during a zero-delay close callback.
function readyEvent(memory, subscriptions, count, fd) {
  for (let i = 0; i < count; i++) {
    const at = subscriptions + i * 48;
    const kind = memory.getUint8(at + 8);
    const id = memory.getUint32(at + 16, true);
    if (kind === READ && id === fd) return at;
    if (kind === CLOCK && i === count - 1 && id === MONOTONIC && memory.getUint16(at + 40, true) === 0) return at;
  }
  throw new Error("Server waits for an unsupported event");
}

// A short read/write is legal. The socket binding sends one vector per call.
function firstBuffer(memory, vector, count) {
  if (count === 0) return new Uint8Array();
  return new Uint8Array(memory.buffer, memory.getUint32(vector, true), memory.getUint32(vector + 4, true));
}
