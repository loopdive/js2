// WASI Preview 1 for one buffered connection. The guest discovers the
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

export async function exchange(module, input) {
  const output = [];
  const closed = Symbol("Connection closed");
  const view = () => new DataView(instance.exports.memory.buffer);
  const wasi = socket(view, input, output, closed);
  // js2 declares file operations even when unused. Do not silently run
  // a program that needs a capability this adapter does not provide.
  for (const { name } of WebAssembly.Module.imports(module)) {
    wasi[name] ??= () => {
      throw new Error(`Unsupported WASI call: ${name}`);
    };
  }
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi });
  try {
    instance.exports._start();
    throw new Error("Server stopped before closing the connection");
  } catch (error) {
    if (error !== closed) throw error;
  }
  return new Uint8Array(await new Blob(output).arrayBuffer());
}

function socket(view, input, output, closed) {
  let accepted = false;
  let offset = 0;
  let polls = 0;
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
      if (accepted) return AGAIN;
      accepted = true;
      return report(out, CLIENT);
    },
    poll_oneoff(subscriptions, events, count, size) {
      if (++polls > 256) throw new Error("Socket poll limit exceeded");
      const memory = view();
      const ready = readyEvent(memory, subscriptions, count, accepted ? CLIENT : LISTENER);
      if (memory.getUint8(ready + 8) === CLOCK) {
        // Advance the scheduler's short relative sleeps without blocking workerd.
        elapsed += memory.getBigUint64(ready + 24, true);
        if (elapsed > 100n * MILLISECOND) throw new Error("Virtual time limit exceeded");
      }
      new Uint8Array(memory.buffer, events, 32).fill(0);
      memory.setBigUint64(events, memory.getBigUint64(ready, true), true);
      memory.setUint8(events + 10, memory.getUint8(ready + 8));
      return report(size, 1);
    },
    fd_read(fd, vector, count, size) {
      if (fd !== CLIENT || !accepted) return BADF;
      const target = firstBuffer(view(), vector, count);
      const part = input.subarray(offset, offset + target.length);
      target.set(part);
      offset += part.length;
      return report(size, part.length);
    },
    fd_write(fd, vector, count, size) {
      if (fd !== 1 && fd !== 2 && !(fd === CLIENT && accepted)) return BADF;
      const bytes = firstBuffer(view(), vector, count);
      if (fd === CLIENT) output.push(bytes.slice());
      else console.log(new TextDecoder().decode(bytes));
      return report(size, bytes.length);
    },
    sock_shutdown: (fd) => (fd === CLIENT && accepted ? 0 : BADF),
    fd_close(fd) {
      // The server would otherwise keep listening for the next request.
      if (fd !== CLIENT || !accepted) return BADF;
      throw closed;
    },
  };
}

// A Preview 1 subscription is 48 bytes: user data, event type, then the
// clock or descriptor. Prefer ready I/O to its timeout. Only a separate,
// relative monotonic sleep can advance the virtual clock.
function readyEvent(memory, subscriptions, count, fd) {
  for (let i = 0; i < count; i++) {
    const at = subscriptions + i * 48;
    const kind = memory.getUint8(at + 8);
    const id = memory.getUint32(at + 16, true);
    if (kind === READ && id === fd) return at;
    if (kind === CLOCK && count === 1 && id === MONOTONIC && memory.getUint16(at + 40, true) === 0) return at;
  }
  throw new Error("Server waits for an unsupported event");
}

// A short read/write is legal. The socket binding sends one vector per call.
function firstBuffer(memory, vector, count) {
  if (count === 0) return new Uint8Array();
  return new Uint8Array(memory.buffer, memory.getUint32(vector, true), memory.getUint32(vector + 4, true));
}
