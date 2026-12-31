// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { pageExchange } from "../src/runtime/page-line.js";
import {
  NEXT,
  OPERATIONS,
  type PageReply,
  type PageRequest,
  REPLY,
  SEND,
  START,
  TAG,
  TAGS,
  WINDOW,
  operation,
} from "../src/shared/contracts/page-abi.js";

const call = START - WINDOW * TAGS - operation("call");
const again = call - REPLY.read * OPERATIONS.length;

it("#9911 keeps arguments of short and longer requests across a reentrant call", () => {
  const requests: PageRequest[] = [];
  const send = pageExchange((request) => {
    requests.push(request);
    if (requests.length === 1) {
      [call - REPLY.lost * OPERATIONS.length, TAG.text + TAGS, 121, TAG.true].forEach(send);
      expect(send(SEND)).toBe(TAG.null);
      expect(send(NEXT)).toBe(TAG.undefined);
    }
    return { value: null, written: undefined };
  });
  for (const words of [
    [call, TAG.keptText, 1, 120, TAG.list + TAGS, TAG.false, TAG.bytes + TAGS, 9],
    [again, TAG.knownText],
    [again, TAG.knownText, TAG.undefined, TAG.number, 2, TAG.buffer + TAGS, 7],
  ]) {
    words.forEach(send);
    expect(send(SEND)).toBe(TAG.null);
    expect(send(NEXT)).toBe(TAG.undefined);
  }
  expect(requests).toStrictEqual([
    ["call", WINDOW, "x", [false], { b: new Uint8Array([9]) }],
    ["call", WINDOW, "y", true],
    ["call", WINDOW, "x"],
    ["call", WINDOW, "x", undefined, 2, { b: new Uint8Array([7]).buffer }],
  ]);
});

it("#9911 distinguishes absent, empty and populated writeback after a longer reply", () => {
  let reply: PageReply = { value: false, written: [null, { b: new Uint8Array([9]) }] };
  const send = pageExchange(() => reply);
  let head = call;
  function check(words: number[]) {
    [head, TAG.text].forEach(send);
    expect(words.map((_, i) => send(i ? NEXT : SEND))).toEqual(words);
    expect(() => send(NEXT)).toThrow(/disagree/);
    head = again;
  }
  check([TAG.false, TAG.list + 2 * TAGS, TAG.null, TAG.bytes + TAGS, 9]);
  for (const [value, tag] of [
    [undefined, TAG.undefined],
    [null, TAG.null],
    [false, TAG.false],
    [true, TAG.true],
  ] as const) {
    reply = { value };
    check([tag]);
    reply = { value, written: undefined };
    check([tag, TAG.undefined]);
    reply = { error: value };
    check([TAG.thrown, tag]);
  }
});
