/** #1484, #2632: the timers and jobs of a command (`--target wasi`), and the polyfill of `poll_oneoff` that they wait on. */
import { describe, it, expect } from "vitest";
import { buildWasiPolyfill } from "../src/runtime.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

describe("timers of a command", () => {
  it("run in the order of their time, after the jobs", async () => {
    const { out, status } = await runWasiCommand(`
      setTimeout(() => { console.log("late"); }, 30);
      setTimeout(() => { console.log("early"); }, 5);
      let ticks = 0;
      const timer = setInterval(() => { console.log("tick"); if (++ticks === 2) clearInterval(timer); }, 1);
      queueMicrotask(() => { console.log("job"); });
      console.log("start");
    `);
    expect(status).toBe(0);
    expect(out.split("\n").filter((line) => line !== "tick")).toEqual(["start", "job", "early", "late", ""]);
    expect(out.match(/tick/g)).toHaveLength(2);
  }, 120_000);

  it("leave a method of the same name alone", async () => {
    const { out } = await runWasiCommand(`
      class Scheduler { setTimeout(fn: () => void, _ms: number): void { fn(); } }
      new Scheduler().setTimeout(() => { console.log("own"); }, 10);
      console.log("end");
    `);
    expect(out).toBe("own\nend\n");
  }, 120_000);
});

describe("WASI timers (#1484) — buildWasiPolyfill poll_oneoff", () => {
  it("provides poll_oneoff that writes nevents and returns 0", () => {
    const polyfill = buildWasiPolyfill();
    // Provide a small memory buffer so poll_oneoff has somewhere to write.
    const mem = new WebAssembly.Memory({ initial: 1 });
    polyfill.setMemory(mem);

    const view = new DataView(mem.buffer);
    const SUB_PTR = 64;
    const EVT_PTR = 112;
    const NEVENTS_PTR = 144;

    // Pre-fill nevents with a non-zero sentinel so we can confirm the shim wrote it.
    view.setUint32(NEVENTS_PTR, 0xdeadbeef, true);

    const errno = polyfill.poll_oneoff(SUB_PTR, EVT_PTR, 1, NEVENTS_PTR);
    expect(errno).toBe(0); // __WASI_ERRNO_SUCCESS

    const nevents = view.getUint32(NEVENTS_PTR, true);
    expect(nevents).toBe(1);
  });

  it("returns -1 when memory is not set", () => {
    const polyfill = buildWasiPolyfill();
    expect(polyfill.poll_oneoff(0, 0, 1, 0)).toBe(-1);
  });
});
