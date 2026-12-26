// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9468 — the modules of Node that ask nothing of the system, in a program: `events`, `stream`, `assert`, `url` and others.

import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { libraryText, shippedFiles } from "../src/node-library/library-text.js";
import { moduleUsesOf } from "../src/node-library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

describe("#9468 what comes with a member", () => {
  const held = (id: string, member: string) =>
    shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set([member])]]), (name) => name === member).files;
  const ids = (id: string, member: string) => held(id, member).map((file) => file.id);

  it("holds what a member loads at its first use", () => {
    expect(ids("events", "once")).toContain("internal/event_target");
    expect(ids("events", "EventEmitter")).not.toContain("internal/event_target");
    expect(ids("stream", "Duplex")).toContain("internal/streams/duplexify");
    expect(ids("diagnostics_channel", "channel")).toContain("internal/process/task_queues");
    expect(ids("stream", "Readable")).not.toContain("internal/streams/duplexify");
  });

  it("holds js2's part in place of Node's `URL` where no module makes one", () => {
    for (const [id, member, isStandIn] of [
      ["events", "EventEmitter", true],
      ["string_decoder", "StringDecoder", true],
      ["url", "URL", false],
    ] as const)
      expect(held(id, member).find((file) => file.id === "internal/url")?.standIn ?? false).toBe(isStandIn);
  });
});

describe("#9468 a program with its cut library, in Node", () => {
  /** What `log` gets from the CommonJS program `text`. */
  const logged = (text: string): string[] => {
    const lines: string[] = [];
    const slots = { __js2wasm_has_slot: () => false, __js2wasm_track_rejections() {}, __js2wasm_run_jobs() {} };
    const context = createContext({ ...slots, log: (line: unknown) => lines.push(String(line)) });
    const uses = moduleUsesOf("a.js", text);
    // `this.x` reads of the file itself.
    uses.delete("a.js");
    const library = libraryText(SHIPPED_LIBRARY, uses, (name) => text.includes(name));
    context.require = (runInContext(`(${library})`, context) as (gaps: string[], cwd: string) => unknown)([], "/");
    runInContext(`{ ${text} }`, context);
    return lines;
  };

  it.each([
    [
      "the static functions of `EventEmitter`",
      `const { EventEmitter } = require("events"); const e = new EventEmitter(); e.on("x", () => {});
       log(EventEmitter.listenerCount(e, "x")); log(typeof EventEmitter.once);`,
      ["1", "function"],
    ],
    ["a function inherited from `Duplex`", `log(typeof require("stream").Transform.from(["a"]).on);`, ["function"]],
    [
      "a class with an `href` that is no URL",
      `const assert = require("assert"); class Link { constructor(h) { this.href = h; } }
       try { assert.deepStrictEqual(new Link("a"), new Link("b")); } catch (e) { log(e.code); }`,
      ["ERR_ASSERTION"],
    ],
    [
      "an `ArrayBuffer` in a message",
      `const E = require("events"); try { new E().emit("error", new ArrayBuffer(1)); } catch (e) { log(e.message); }`,
      ["Unhandled error. (ArrayBuffer { [Uint8Contents]: <00>, [byteLength]: 1 })"],
    ],
  ])("has %s", (_, text, lines) => {
    expect(logged(text)).toEqual(lines);
  });
});

it(
  "#9468 `events`, `stream`, `buffer` and `string_decoder` do what they do in Node",
  { timeout: 1_200_000 },
  async () => {
    const program = `import EventEmitter, { once } from "node:events";
import { Buffer } from "node:buffer";
import { Readable, Transform, pipeline } from "node:stream";
import { StringDecoder } from "node:string_decoder";
const shop = new EventEmitter();
shop.once("sale", (n) => console.log("first " + n));
shop.on("sale", (n) => console.log("sale " + n));
shop.emit("sale", 1);
shop.emit("sale", 2);
once(shop, "end").then(([v]) => console.log("end " + v));
shop.emit("end", 7);
const euro = Buffer.from("€");
const decoder = new StringDecoder("utf8");
console.log(euro.toString("hex"), decoder.write(euro.subarray(0, 2)) + decoder.end(euro.subarray(2)));
let text = "";
const up = new Transform({ transform(chunk, _, done) { done(null, chunk.toString().toUpperCase()); } });
up.on("data", (d) => { text += d; });
pipeline(Readable.from(["a", "b"]), up, (error) => console.log(error ? error.message : "done " + text));`;
    expect(await runOnIrPath(program)).toEqual({
      printed: `first 1
sale 1
sale 2
e282ac €
end 7
done AB
`,
      errors: [],
    });
  },
);
