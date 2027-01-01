// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10867) `MessageChannel`, `MessagePort` and `MessageEvent`. The program also runs in Node, whose answers are the reference.
import { it } from "vitest";
import { answersAsNode } from "./helpers/cases-as-node.js";

/** Runs `body` with the ports `a` and `b` of a channel, and answers its `log` once all messages are through. */
const logged = (body: string): string => `const log = []; const { port1: a, port2: b } = new MessageChannel();
  ${body}; await new Promise((resolve) => setTimeout(resolve, 20)); return log;`;
const refused = (body: string): string => `const { port1: a, port2: b } = new MessageChannel();
  const error = (() => { try { ${body}; } catch (error) { return error; } })();
  return [error.name, error.code, error.message, error instanceof DOMException];`;

it(
  "#10867 passes messages as Node does",
  () =>
    answersAsNode({
      handler: logged(`b.onmessage = (e) => log.push(e.data, e.type, e.ports.length, e.origin, e.lastEventId, e.source,
      e.target === b, e instanceof MessageEvent, Object.isFrozen(e.ports)); a.postMessage({ x: [1] })`),
      clones: logged(
        `const sent = { n: 1 }; b.onmessage = (e) => log.push(e.data.n, e.data === sent); a.postMessage(sent); sent.n = 2`,
      ),
      plain:
        logged(`const f = (...values) => log.push(...values); b.on("message", f); b.once("message", f); b.on("message", f);
      a.postMessage(1); a.postMessage(2)`),
      off: logged(
        `const f = (value) => { log.push(value); b.off("message", f); }; b.on("message", f); a.postMessage(1); a.postMessage(2)`,
      ),
      listener: logged(`b.addEventListener("message", (e) => log.push(e.data)); a.postMessage(1)`),
      waits: logged(
        `a.postMessage(1); a.postMessage(2); await 0; setTimeout(() => { b.onmessage = (e) => log.push(e.data); }, 5)`,
      ),
      removed: logged(
        `b.onmessage = () => log.push("no"); b.onmessage = null; a.postMessage(1); log.push(b.onmessage, b.onmessageerror)`,
      ),
      order: logged(`b.onmessage = () => { log.push("message"); Promise.resolve().then(() => log.push("job")); };
      a.postMessage(1); a.postMessage(2); setImmediate(() => log.push("immediate")); queueMicrotask(() => log.push("first"))`),
      both: logged(
        `a.onmessage = (e) => log.push(e.data); b.onmessage = (e) => b.postMessage(e.data + 1); a.postMessage(1)`,
      ),
      closes:
        logged(`b.on("message", (v) => log.push(v)); b.on("close", (e) => log.push("b", typeof e)); a.on("close", () => log.push("a"));
      a.postMessage(1); a.close(); a.postMessage(2); b.postMessage(3); a.close()`),
      closedUnheard: logged(`b.addEventListener("close", (e) => log.push(e.type)); a.close()`),
      buffer:
        logged(`const bytes = new Uint8Array([1, 2]); b.onmessage = (e) => log.push(e.data[1], e.ports.length); a.postMessage(bytes, [bytes.buffer]);
      log.push(bytes.length)`),
      port: logged(`const other = new MessageChannel(); other.port1.postMessage("early");
      b.onmessage = ({ data, ports }) => { log.push(data.port === ports[0], data.port === other.port2, data.port instanceof MessagePort);
        data.port.onmessage = (e) => log.push(e.data); data.port.postMessage("back"); };
      other.port1.onmessage = (e) => log.push(e.data); a.postMessage({ port: other.port2 }, { transfer: [other.port2] })`).replace(
        // Two channels have no order between them.
        "return log",
        "return log.sort()",
      ),
      structuredClone: `const { port1 } = new MessageChannel(); const clone = structuredClone([port1], { transfer: [port1] });
      return [clone[0] instanceof MessagePort, clone[0] === port1];`,
      views: `return [new Float16Array([1.5]), new BigInt64Array([2n]), new Uint8ClampedArray([300]), new DataView(new ArrayBuffer(3), 1)]
      .map((view) => { const clone = structuredClone(view); return [clone[Symbol.toStringTag], String(clone[0]), clone.byteLength]; });`,
      unlisted: refused("a.postMessage({ b })"),
      itself: refused("a.postMessage(1, [a])"),
      closedOne: refused("const c = new MessageChannel(); c.port1.close(); a.postMessage(1, [c.port1])"),
      nothing: refused("a.postMessage()"),
      constructed: refused("new MessagePort()"),
      event: `const { port1 } = new MessageChannel(); const e = new MessageEvent("x", { data: 1, origin: "o", lastEventId: "i", ports: [port1] });
      const empty = new MessageEvent("y"); return [e.type, e.data, e.origin, e.lastEventId, e.ports[0] === port1, empty.data, empty.source, empty.ports];`,
      shape: `const channel = new MessageChannel(); const { port1 } = channel; const before = port1.hasRef(); port1.on("message", () => {});
      const kept = port1.hasRef(); port1.unref(); const names = [MessageChannel.name, MessagePort.name, MessageEvent.name];
      const answer = [Object.keys(channel), before, kept, port1.hasRef(), port1 instanceof EventTarget, names]; channel.port2.close(); return answer;`,
    }),
  300_000,
);
