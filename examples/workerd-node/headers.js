// Each side owns its connection and framing. A Connection field may name
// additional fields that only apply to that hop.
const local = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "host",
  "expect",
  "x-wasm-request",
]);

function* forwarded(headers) {
  const tokens = new Set();
  const connection = headers.get("connection");
  if (connection) {
    for (const token of connection.split(",")) tokens.add(token.trim().toLowerCase());
  }
  for (const [name, value] of headers) {
    if (!local.has(name) && !tokens.has(name)) yield [name, value];
  }
}

export const HEAD_LIMIT = 16384;

export function requestHead(request, size) {
  const { pathname, search, host } = new URL(request.url);
  let head = `${request.method} ${pathname}${search} HTTP/1.0\r\nHost: ${host}\r\nContent-Length: ${size}\r\n`;
  for (const [name, value] of forwarded(request.headers)) {
    head += `${name}: ${value}\r\n`;
    if (head.length > HEAD_LIMIT) return null;
  }
  head += "\r\n";
  if (head.length > HEAD_LIMIT) return null;
  // Fetch exposes HTTP field values as byte strings. UTF-8 would expand bytes above 127.
  const bytes = new Uint8Array(head.length);
  for (let i = 0; i < head.length; i++) bytes[i] = head.charCodeAt(i);
  return bytes;
}

export function responseHead(head, calls) {
  const [line, ...fields] = head.slice(0, -4).split("\r\n");
  const match = /^HTTP\/1\.[01] (\d{3}) /.exec(line);
  if (!match) throw new Error("Unsupported HTTP response");
  const guest = new Headers();
  for (const field of fields) {
    const colon = field.indexOf(":");
    if (colon < 1) throw new Error("Invalid HTTP response header");
    guest.append(field.slice(0, colon), field.slice(colon + 1));
  }
  if (guest.has("transfer-encoding")) throw new Error("Unsupported HTTP response framing");
  const headers = new Headers({ "x-wasm-request": String(calls) });
  for (const [name, value] of forwarded(guest)) headers.append(name, value);
  return { status: Number(match[1]), headers };
}
