// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { HEAD_LIMIT, requestHead, responseHead } from "../examples/workerd-node/headers.js";

it("rebuilds HTTP framing and drops connection-specific fields while preserving header bytes", () => {
  const request = new Request("https://example.test:8443/path?q=%C3%A9", {
    method: "POST",
    headers: {
      "X-Id": "café:1",
      "Content-Length": "999",
      "Transfer-Encoding": "chunked",
      Connection: "Keep-Alive, X-Private",
      "x-private": "omit",
      "x-wasm-request": "90",
      Host: "wrong.test",
    },
  });
  const head = Buffer.from(requestHead(request, 5)).toString("latin1");
  expect(head).toBe(
    "POST /path?q=%C3%A9 HTTP/1.0\r\nHost: example.test:8443\r\nContent-Length: 5\r\nx-id: café:1\r\n\r\n",
  );
});

it("limits the whole request head, including the target and terminating blank line", () => {
  const url = "https://example.test/";
  const space = HEAD_LIMIT - requestHead(new Request(url), 0).length;
  expect(requestHead(new Request(url + "x".repeat(space)), 0)).toHaveLength(HEAD_LIMIT);
  expect(requestHead(new Request(url + "x".repeat(space + 1)), 0)).toBeNull();
});

it("keeps response cookies separate and protects the host's instance counter", () => {
  const { status, headers } = responseHead(
    "HTTP/1.1 200 OK\r\nSet-Cookie: a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT\r\n" +
      "Set-Cookie: b=2\r\nX-Private: omit\r\nConnection: close, x-private\r\n" +
      "Content-Length: 10\r\nX-Wasm-Request: 999\r\nX-Id: a:b\r\n\r\n",
    7,
  );
  expect(status).toBe(200);
  expect(headers.getSetCookie()).toEqual(["a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT", "b=2"]);
  expect(headers.get("x-wasm-request")).toBe("7");
  expect(headers.get("x-id")).toBe("a:b");
  for (const name of ["content-length", "connection", "x-private"]) expect(headers.has(name)).toBe(false);
});

it("rejects malformed or chunk-framed guest responses", () => {
  for (const field of ["no colon", "Transfer-Encoding: chunked"]) {
    expect(() => responseHead("HTTP/1.0 200 OK\r\n" + field + "\r\n\r\n", 1)).toThrow();
  }
});
