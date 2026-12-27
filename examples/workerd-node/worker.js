import server from "./server.wasm";
import { exchange } from "./socket.js";

const LIMIT = 64 * 1024;

// One HTTP/1.0 request per connection. Only the body and request target cross
// from the client. We supply the framing ourselves, including the byte count.
async function serialize(request) {
  const { pathname, search } = new URL(request.url);
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.length;
      if (size > LIMIT) return null;
      chunks.push(chunk);
    }
  }
  const head = `${request.method} ${pathname}${search} HTTP/1.0\r\nHost: localhost\r\nContent-Length: ${size}\r\n\r\n`;
  return new Uint8Array(await new Blob([head, ...chunks]).arrayBuffer());
}

// HTTP/1.0 lets the server end the body by closing the connection, even for
// response.write(). Keep the body as bytes and forward only the media type.
function responseOf(bytes, method) {
  const end = bytes.findIndex(
    (byte, i) => byte === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10,
  );
  if (end < 0) throw new Error("Missing HTTP response head");
  const head = new TextDecoder().decode(bytes.subarray(0, end));
  const status = /^HTTP\/1\.[01] (\d{3}) /.exec(head);
  if (!status || /^transfer-encoding:/im.test(head)) throw new Error("Unsupported HTTP response");
  const headers = new Headers();
  const type = /^content-type: *([^\r\n]+)/im.exec(head);
  if (type) headers.set("content-type", type[1]);
  return new Response(method === "HEAD" ? null : bytes.subarray(end + 4), { status: Number(status[1]), headers });
}

export default {
  async fetch(request) {
    try {
      const input = await serialize(request);
      if (!input) return new Response("Body too large", { status: 413 });
      return responseOf(await exchange(server, input), request.method);
    } catch (error) {
      console.error("WASI server failed", error);
      return new Response("Bad gateway", { status: 502 });
    }
  },
};
