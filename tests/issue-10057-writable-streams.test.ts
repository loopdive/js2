// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10057 — `WritableStream` on the IR path. Each program also runs in Node, whose answers are the reference.
import { it, vi } from "vitest";
import { answersAsNode } from "./helpers/answers-as-node.js";

vi.setConfig({ testTimeout: 400_000 });

it("writes one chunk after the other and says when there is room", () =>
  answersAsNode({
    order: `const log = []; const stream = new WritableStream({ start() { log.push("start"); },
          async write(chunk) { log.push("in " + chunk); await null; log.push("out " + chunk); }, close() { log.push("close"); } });
        const writer = stream.getWriter(); const all = [writer.write(1), writer.write(2), writer.close()];
        log.push(writer.desiredSize); await Promise.all(all); await writer.closed; return [log, writer.desiredSize, stream.locked];`,
    room: `const sizes = []; let go; const stream = new WritableStream({ write: () => new Promise((resolve) => { go = resolve; }) },
          { highWaterMark: 3, size: (chunk) => chunk.length });
        const writer = stream.getWriter(); await writer.ready; sizes.push(writer.desiredSize); const first = writer.write("abc"); sizes.push(writer.desiredSize);
        let isReady = false; const ready = writer.ready.then(() => { isReady = true; }); await null; await null; sizes.push(isReady);
        go(); await first; await ready; sizes.push(isReady, writer.desiredSize); return sizes;`,
    lock: `const stream = new WritableStream(); const writer = stream.getWriter(); const { closed, ready } = writer;
        const seen = [stream.locked, await errorOf(() => stream.getWriter()), await errorOf(() => stream.close()), await errorOf(() => stream.abort())];
        writer.releaseLock(); writer.releaseLock();
        return [seen, stream.locked, await errorOf(() => closed), await errorOf(() => ready), await errorOf(() => writer.closed), await errorOf(() => writer.ready),
          await errorOf(() => writer.write(1)), await errorOf(() => writer.close()), await errorOf(() => writer.abort()), await errorOf(() => writer.desiredSize),
          await errorOf(() => stream.close()), await errorOf(() => stream.getWriter().closed)];`,
    closing: `const stream = new WritableStream(); const writer = stream.getWriter(); const closing = writer.close();
        const seen = [await errorOf(() => writer.close()), await errorOf(() => writer.write(1))]; await closing;
        const late = [await errorOf(() => writer.close()), await errorOf(() => writer.write(1)), await writer.abort("x")]; return [seen, late];`,
    shapes: `const { prototype } = WritableStream; const writer = new WritableStream().getWriter();
        return [Object.keys(prototype).sort(), Object.keys(WritableStreamDefaultWriter.prototype).sort(), String(writer), WritableStream.length, Object.keys(globalThis).includes("WritableStream"),
          await errorOf(() => new WritableStreamDefaultController()), await errorOf(() => new WritableStreamDefaultWriter({})), Object.getOwnPropertyNames(writer)];`,
  }));

it("fails and aborts like Node", () =>
  answersAsNode({
    write: `const log = []; const stream = new WritableStream({ write(chunk) { if (chunk === 2) throw new RangeError("no"); }, close() { log.push("close"); }, abort() { log.push("abort"); } });
        const writer = stream.getWriter(); const writes = [1, 2, 3].map((chunk) => errorOf(() => writer.write(chunk))); const closing = errorOf(() => writer.close());
        return [await Promise.all(writes), await closing, await errorOf(() => writer.closed), await errorOf(() => writer.ready), await errorOf(() => writer.write(4)), writer.desiredSize, log];`,
    abort: `const log = []; let inner; let go; const stream = new WritableStream({ start(controller) { inner = controller; controller.signal.addEventListener("abort", () => log.push("signal " + controller.signal.reason)); },
          write: () => new Promise((resolve) => { go = resolve; }), abort(reason) { log.push("abort " + reason); } });
        const writer = stream.getWriter(); await writer.ready; const first = errorOf(() => writer.write(1)); const second = errorOf(() => writer.write(2)); await null;
        const aborting = writer.abort("why"); log.push(writer.desiredSize); const again = writer.abort("again"); log.push("waits"); go(); await aborting; await again;
        return [log, await first, await second, await writer.closed.catch((reason) => reason), await writer.ready.catch((reason) => reason), inner.signal.aborted];`,
    controller: `let inner; const stream = new WritableStream({ start(controller) { inner = controller; } }); const writer = stream.getWriter(); await writer.ready;
        inner.error(new SyntaxError("s")); inner.error(new Error("later")); return [await errorOf(() => writer.closed), await errorOf(() => writer.write(1)), await writer.abort()];`,
    start: `const early = await errorOf(() => new WritableStream({ start() { throw new EvalError("e"); } }));
        const writer = new WritableStream({ start: () => Promise.reject(new EvalError("e")) }).getWriter();
        return [early, await errorOf(() => writer.write(1)), await errorOf(() => writer.closed)];`,
    close: `const failing = new WritableStream({ close() { throw new SyntaxError("c"); } }).getWriter(); const one = await errorOf(() => failing.close());
        const aborting = new WritableStream({ abort() { throw new SyntaxError("a"); } }).getWriter(); const two = await errorOf(() => aborting.abort("r"));
        return [one, await errorOf(() => failing.closed), two, await aborting.closed.catch((reason) => reason)];`,
    sizes: `const seen = []; for (const size of [() => NaN, () => -1, () => Infinity, () => { throw new SyntaxError("s"); }]) {
          const writer = new WritableStream({}, { size }).getWriter(); seen.push(await errorOf(() => writer.write(1)), await errorOf(() => writer.closed)); }
        return [seen, await errorOf(() => new WritableStream({}, { highWaterMark: NaN })), await errorOf(() => new WritableStream({}, { highWaterMark: -1 })), await errorOf(() => new WritableStream({ type: "bytes" }))];`,
  }));

it("treats arguments and the end of a stream like Node", () =>
  answersAsNode({
    arguments: `const seen = []; for (const [sink, strategy] of [[{}, { highWaterMark: 3n }], [{}, { size: 5 }], [{}, { size: null }], [5], [{}, 5], [{ write: 5 }], [{ start: 5 }], [{ abort: 5 }], [{}, null], [{}, { highWaterMark: "2" }], [{}, { highWaterMark: null }]])
          seen.push(await errorOf(() => new WritableStream(sink, strategy)));
        return [seen, new WritableStream({}, { highWaterMark: null }).getWriter().desiredSize];`,
    calls: `const log = []; const sink = { name: "s", write(chunk) { log.push(this.name + chunk); } }; const strategy = { size(chunk) { "use strict"; log.push(this === undefined); return 1; } };
        const writer = new WritableStream(sink, strategy).getWriter(); sink.write = () => log.push("replaced"); await writer.write(1); return log;`,
    sizes: `const log = []; const make = (sink) => new WritableStream(sink, { size() { log.push("size"); return 1; } }).getWriter();
        const closed = make({}); await closed.ready; await closed.close(); await errorOf(() => closed.write(1));
        let inner; const failed = make({ start(controller) { inner = controller; } }); inner.error(new Error("e")); await errorOf(() => failed.write(1));
        const aborted = make({}); await aborted.abort(new Error("a")); await errorOf(() => aborted.write(1));
        const broken = make({ write() { throw new Error("w"); } }); await errorOf(() => broken.write(1)); await errorOf(() => broken.write(2)); return log;`,
    fractions: `const writer = new WritableStream({}, { highWaterMark: 0, size: (chunk) => chunk }).getWriter(); await Promise.all([writer.write(0.7), writer.write(0.1)]); return writer.desiredSize;`,
    order: `const log = []; const turns = (async () => { for (let turn = 0; turn < 12; turn++) { log.push(turn); await null; } })();
        const writer = new WritableStream({ async start() {}, async write() { log.push("write"); }, async close() { log.push("close"); } }).getWriter();
        writer.write(1).then(() => log.push("written")); writer.close().then(() => log.push("closed")); writer.closed.then(() => log.push("end")); await turns; return log;`,
  }));

it("lets a program extend the stream and its writer", () =>
  answersAsNode({
    heirs: `const log = [];
        class Counted extends WritableStream { constructor(sink, strategy, stats) { super(sink, strategy); Object.defineProperty(this, "stats", { value: stats }); } getWriter() { return new Counting(this); } }
        class Counting extends WritableStreamDefaultWriter { constructor(stream) { super(stream); this.stats = stream.stats; } write(chunk) { this.stats.count++; return super.write(chunk); } }
        const stream = new Counted({ write(chunk) { log.push(chunk); } }, { highWaterMark: 2 }, { count: 0 }); const writer = stream.getWriter();
        await writer.write("a"); await writer.write("b"); await writer.close();
        return [log, writer.stats, stream instanceof WritableStream, writer instanceof Counting, stream.locked];`,
  }));
