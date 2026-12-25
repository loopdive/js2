// The JavaScript part of the Worker: it hands each request to a fresh instance
// of the compiled module and turns the module's output into a Response.
// Workers forbid compiling Wasm at run time, so the module is imported and
// compiled ahead of time by the platform.
import handler from "./handler.wasm";

const ERRNO_SUCCESS = 0;
const ERRNO_BADF = 8;

/** The other calls that the module knows, for files and clocks. A Worker has neither, and the handler makes none. */
const unavailable = Object.fromEntries(WebAssembly.Module.imports(handler).map(({ name }) => [name, () => ERRNO_BADF]));

/** The WASI Preview 1 calls of the handler: read fd 0, write fds 1 and 2, exit. */
function wasi(input, output, memory) {
  let read = 0;
  const buffers = (iovs, count) => {
    const view = new DataView(memory().buffer);
    return Array.from({ length: count }, (_, i) => {
      const entry = iovs + i * 8;
      return new Uint8Array(memory().buffer, view.getUint32(entry, true), view.getUint32(entry + 4, true));
    });
  };
  const report = (pointer, bytes) => {
    new DataView(memory().buffer).setUint32(pointer, bytes, true);
    return ERRNO_SUCCESS;
  };
  return {
    ...unavailable,
    fd_read(fd, iovs, count, readPointer) {
      if (fd !== 0) return ERRNO_BADF;
      const start = read;
      for (const buffer of buffers(iovs, count)) {
        const part = input.subarray(read, read + buffer.length);
        buffer.set(part);
        read += part.length;
      }
      return report(readPointer, read - start);
    },
    fd_write(fd, iovs, count, writtenPointer) {
      if (!(fd in output)) return ERRNO_BADF;
      let written = 0;
      for (const buffer of buffers(iovs, count)) {
        output[fd].push(buffer.slice());
        written += buffer.length;
      }
      return report(writtenPointer, written);
    },
    proc_exit(code) {
      throw new Error(`the module exited with code ${code}`);
    },
  };
}

const text = (chunks) => new Blob(chunks).text();

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const input = JSON.stringify({ method: request.method, path: pathname, body: await request.text() });
    const output = { 1: [], 2: [] };
    let instance;
    try {
      instance = await WebAssembly.instantiate(handler, {
        wasi_snapshot_preview1: wasi(new TextEncoder().encode(input), output, () => instance.exports.memory),
      });
      instance.exports._start();
    } catch (error) {
      console.error("handler failed:", String(error), await text(output[2]));
      return new Response("Internal error", { status: 500 });
    }
    const { status, body } = JSON.parse(await text(output[1]));
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  },
};
