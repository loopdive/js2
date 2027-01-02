// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11052) Node's `events` takes the global event targets, which are of js2's own library.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const PROGRAM = `
import { getEventListeners, getMaxListeners, listenerCount, once, setMaxListeners } from "node:events";
const controller = new AbortController();
const { signal } = controller;
const first = () => console.log("first");
const second = { handleEvent: () => console.log("second") };
signal.addEventListener("abort", first);
signal.addEventListener("abort", second, { once: true });
const show = (target) => {
  const listeners = getEventListeners(target, "abort");
  console.log(listeners.length, listeners[0] === first, listeners[1] === second, listenerCount(target, "abort"));
};
show(signal);
setMaxListeners(20, signal);
console.log(getMaxListeners(signal), listenerCount(signal, "other"));
controller.abort();
show(signal);
signal.removeEventListener("abort", first);
show(signal);
for (const wrong of [{}, { addEventListener() {} }])
  try { getEventListeners(wrong, "abort"); } catch (error) { console.log(error.code); }
const target = new EventTarget();
once(target, "ready").then(([event]) => console.log(event.type, event.target === target));
target.dispatchEvent(new Event("ready"));
`;

it("answers Node's questions about a signal and a target", async () => {
  const { printed, errors } = await runOnIrPath(PROGRAM, { target: "standalone", platform: "node" });
  expect(errors).toEqual([]);
  // As Node 24 prints it. In Node 22, `listenerCount` knows no targets.
  expect(printed.trim().split("\n")).toEqual([
    "2 true true 2",
    "20 0",
    "first",
    "second",
    "1 true false 1",
    "0 false false 0",
    "ERR_INVALID_ARG_TYPE",
    "ERR_INVALID_ARG_TYPE",
    "ready true",
  ]);
}, 240_000);
