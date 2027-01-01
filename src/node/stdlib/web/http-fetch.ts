// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10482) The HTTP client of the command, on the same guest sockets as node:net and node:http. */
import { fetchFailure, setHttpTransport } from "../../../stdlib/web/fetch.js";
import { Headers } from "../../../stdlib/web/headers.js";
import type { Request } from "../../../stdlib/web/request.js";
import { fetchedResponse, NO_BODY_STATUS, REDIRECT_STATUS, type Response } from "../../../stdlib/web/response.js";
import { ReadableStream } from "../../../stdlib/web/streams.js";
import { URL } from "../../../stdlib/web/url.js";

type Http = typeof import("node:http");
type Incoming = import("node:http").IncomingMessage;

function localHost(url: URL): string {
  const name = url.hostname;
  if (url.protocol !== "http:" || url.username || url.password) fetchFailure("unsupported HTTP URL");
  if (name === "[::1]") return "::1";
  if (name === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(name)) return name;
  return fetchFailure("js2 HTTP transport can only reach loopback servers in this command");
}

function responseHeaders(incoming: Incoming): Headers {
  const headers = new Headers();
  const raw = incoming.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) headers.append(raw[i]!, raw[i + 1]!);
  return headers;
}

function requestHeaders(request: Request, body: Uint8Array | null): Record<string, string> {
  const headers: Record<string, string> = Object.create(null);
  request.headers.forEach((value, name) => {
    headers[name] = value;
  });
  headers.accept ??= "*/*";
  headers["accept-language"] ??= "*";
  headers["user-agent"] ??= "node";
  headers["sec-fetch-mode"] = request.mode;
  // Ask the server for the identity representation until we can inflate an encoded response.
  headers["accept-encoding"] = "identity";
  if (body !== null) headers["content-length"] = String(body.length);
  return headers;
}

function exchange(
  http: Http,
  request: Request,
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Uint8Array | null,
): Promise<Incoming> {
  const hostname = localHost(url);
  const { signal } = request;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const client = http.request(
      {
        hostname,
        port: url.port || 80,
        method,
        headers,
        path: url.pathname + url.search,
        agent: false,
      },
      resolve,
    );
    const cancel = () => {
      reject(signal.reason);
      client.destroy();
    };
    signal.addEventListener("abort", cancel, { once: true });
    client.once("response", () => signal.removeEventListener("abort", cancel));
    client.once("error", (cause) => {
      signal.removeEventListener("abort", cancel);
      reject(new TypeError("fetch failed", { cause }));
    });
    client.end(body ?? undefined);
  });
}

function incomingBody(incoming: Incoming, { signal }: Request): ReadableStream {
  return new ReadableStream({
    start(controller) {
      const abort = () => {
        controller.error(signal.reason);
        incoming.destroy();
      };
      signal.addEventListener("abort", abort, { once: true });
      incoming.once("close", () => signal.removeEventListener("abort", abort));
      incoming.on("data", (chunk: Uint8Array) => {
        controller.enqueue(new Uint8Array(chunk));
        if (controller.desiredSize === 0) incoming.pause();
      });
      incoming.once("end", () => controller.close());
      incoming.once("error", (cause) => controller.error(new TypeError("terminated", { cause })));
      if (signal.aborted) abort();
    },
    pull() {
      incoming.resume();
    },
    cancel() {
      incoming.destroy();
    },
  });
}

async function fetchHttp(http: Http, request: Request, url: URL): Promise<Response> {
  let method = request.method;
  let body = request.body === null ? null : await request.bytes();
  const headers = requestHeaders(request, body);
  for (let redirects = 0; ; redirects++) {
    const incoming = await exchange(http, request, url, method, headers, body);
    const status = incoming.statusCode!;
    const fields = responseHeaders(incoming);
    const location = fields.get("location");
    if (!REDIRECT_STATUS.includes(status) || request.redirect === "manual" || location === null) {
      const empty = method === "HEAD" || NO_BODY_STATUS.includes(status);
      if (empty) incoming.resume();
      return fetchedResponse(
        url.href,
        empty ? null : incomingBody(incoming, request),
        {
          status,
          statusText: incoming.statusMessage ?? "",
          headers: fields,
        },
        redirects !== 0,
      );
    }
    incoming.resume();
    if (request.redirect === "error") fetchFailure("unexpected redirect");
    if (redirects === 20) fetchFailure("redirect count exceeded");
    const next = new URL(location, url);
    next.hash = "";
    if (url.origin !== next.origin) {
      for (const name of ["authorization", "cookie", "proxy-authorization", "host"])
        Reflect.deleteProperty(headers, name);
    }
    if (((status === 301 || status === 302) && method === "POST") || (status === 303 && method !== "HEAD")) {
      method = "GET";
      body = null;
      for (const name of ["content-type", "content-length", "content-language", "content-encoding", "content-location"])
        Reflect.deleteProperty(headers, name);
    }
    url = next;
  }
}

export function installHttpFetch(load: () => Http): void {
  setHttpTransport((request, url) => fetchHttp(load(), request, url));
}
