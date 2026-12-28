import { HEAD_LIMIT, requestHead, responseHead } from "./headers.js";
import server from "./command.wasm";
import { createServer } from "./socket.js";

const exchange = createServer(server);
const LIMIT = 64 * 1024;

// HTTP/1.0 needs a byte count. Stream known lengths and bound the fallback
// for chunked uploads before starting the guest.
async function inputOf(request) {
  let size = Number(request.headers.get("content-length"));
  let reader;
  const queued = [];
  if (request.body && request.headers.has("content-length")) {
    if (!Number.isSafeInteger(size) || size < 0 || size > LIMIT) return new Response("Body too large", { status: 413 });
    reader = request.body.getReader();
  } else if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.length;
      if (size > LIMIT) return new Response("Body too large", { status: 413 });
      queued.push(chunk);
    }
  }
  let pending = requestHead(request, size);
  if (!pending) return new Response("Request headers too large", { status: 431 });
  return async (target) => {
    if (!pending.length) {
      pending = reader ? (await reader.read()).value : queued.shift();
      if (!pending) {
        if (size !== 0) throw new Error("Truncated upload");
        pending = new Uint8Array();
        return 0;
      }
      size -= pending.length;
      if (size < 0) throw new Error("Invalid body length");
    }
    const part = pending.subarray(0, target.length);
    target.set(part);
    pending = pending.subarray(part.length);
    return part.length;
  };
}

// The guest writes an HTTP/1.0-compatible response delimited by connection close.
function outputFor(method) {
  const { promise, resolve, reject } = Promise.withResolvers();
  let started = false;
  let controller;
  let head = "";
  function write(bytes, calls) {
    if (!started) {
      let end = 0;
      while (!head.endsWith("\r\n\r\n")) {
        if (end === bytes.length) return;
        head += String.fromCharCode(bytes[end++]);
        if (head.length > HEAD_LIMIT) throw new Error("Response headers too large");
      }
      const { status, headers } = responseHead(head, calls);
      const noBody = method === "HEAD" || status === 204 || status === 205 || status === 304;
      const stream = noBody
        ? null
        : new ReadableStream({
            start(c) {
              controller = c;
            },
          });
      resolve(new Response(stream, { status, headers, encodeBody: "manual" }));
      started = true;
      bytes = bytes.subarray(end);
    }
    if (bytes.length) controller?.enqueue(bytes);
  }
  function finish() {
    if (!started) throw new Error("Missing HTTP response head");
    controller?.close();
  }
  function fail(error) {
    if (!started) return reject(error);
    console.error("WASI response interrupted", error);
    controller?.error(error);
  }
  return { promise, write, finish, fail };
}

export default {
  async fetch(request, env, ctx) {
    try {
      const read = await inputOf(request);
      if (read instanceof Response) return read;
      const { promise, write, finish, fail } = outputFor(request.method);
      ctx.waitUntil(exchange({ read, write }, env.FRESH).then(finish).catch(fail));
      return await promise;
    } catch (error) {
      console.error("WASI server failed", error);
      return new Response("Bad gateway", { status: 502 });
    }
  },
};
