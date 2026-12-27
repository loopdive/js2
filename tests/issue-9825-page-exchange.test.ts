// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { PageHost } from "../src/runtime/page-host.js";
import { pageExchange } from "../src/runtime/page-line.js";
import {
  NEXT,
  OPERATIONS,
  REPLY,
  SEND,
  START,
  TAG,
  TAGS,
  WINDOW,
  operation,
} from "../src/shared/contracts/page-abi.js";

const call = START - WINDOW * TAGS - operation("call");
const units = (name: string) => Array.from({ length: name.length }, (_, i) => name.charCodeAt(i));
const text = (name: string) => [TAG.text + TAGS * name.length, ...units(name)];

it("#9825 keeps writeback positions and the empty writeback word across nested calls", () => {
  const pageGlobals = {
    inner: () => true,
    outer: (name: string, a: Uint8Array, x: number, b: ArrayBuffer) => {
      expect([name, a[0], x, new Uint8Array(b)[0]]).toEqual(["arg", 1, -3, 5]);
      for (const word of [call - REPLY.lost * OPERATIONS.length, ...text("inner")]) page.exchange(word);
      expect(page.exchange(SEND)).toBe(TAG.true);
      expect(page.exchange(NEXT)).toBe(TAG.undefined);
      expect(() => page.exchange(NEXT)).toThrow(/disagree/);
      a[0] = 2;
      new Uint8Array(b)[0] = 6;
      return null;
    },
  };
  const page = new PageHost({ pageGlobals }, () => undefined);
  const words = [call, ...text("outer"), ...text("arg"), TAG.bytes + TAGS, 1, TAG.negative, 3, TAG.buffer + TAGS, 5];
  words.forEach(page.exchange);
  expect(page.exchange(SEND)).toBe(TAG.null);
  const written = [TAG.list + 4 * TAGS, TAG.null, TAG.bytes + TAGS, 2, TAG.null, TAG.buffer + TAGS, 6];
  expect(written.map(() => page.exchange(NEXT))).toEqual(written);
  expect(() => page.exchange(NEXT)).toThrow(/disagree/);
});

it("#9825 drops interrupted payloads and rejects a non-text member before dispatch", () => {
  const requests: unknown[] = [];
  const send = pageExchange((request) => {
    requests.push(request);
    return { value: null };
  });
  [call, ...text("unfinished"), TAG.list + 2 * TAGS, TAG.true, call, TAG.null].forEach(send);
  expect(() => send(SEND)).toThrow(/disagree/);
  expect(requests).toEqual([]);
  [call - REPLY.lost * OPERATIONS.length, ...text("valid"), TAG.list + TAGS, TAG.true].forEach(send);
  expect(send(SEND)).toBe(TAG.null);
  expect(requests).toEqual([["call", WINDOW, "valid", [true]]]);
});

it("#9825 decodes a cached member before its arguments, including both UTF-16 units", () => {
  const requests: unknown[] = [];
  const send = pageExchange((request) => {
    requests.push(request);
    return { value: true };
  });
  const name = "item🚀";
  [call, TAG.keptText, name.length, ...units(name), TAG.false].forEach(send);
  expect(send(SEND)).toBe(TAG.true);
  [call - REPLY.read * OPERATIONS.length, TAG.knownText, TAG.true].forEach(send);
  expect(send(SEND)).toBe(TAG.true);
  expect(requests).toEqual([
    ["call", WINDOW, name, false],
    ["call", WINDOW, name, true],
  ]);
});
