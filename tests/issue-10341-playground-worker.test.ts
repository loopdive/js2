// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { BuildWorker } from "../website/playground/build-worker.js";

const { Compiler, workers } = vi.hoisted(() => {
  const workers: Compiler[] = [];
  class Compiler {
    postMessage = vi.fn();
    terminate = vi.fn();
    onmessage!: (event: { data: { result: string } }) => void;
    onerror!: (event: { message: string }) => void;
    constructor() {
      workers.push(this);
    }
  }
  return { Compiler, workers };
});

vi.mock("../website/playground/compiler-worker.js?worker", () => ({ default: Compiler }));

it("reuses complete builds, invalidates a changed backend and ignores late replies after cancellation", async () => {
  const builder = new BuildWorker();
  const request = {
    sources: { "main.js": 'import "./other.js";', "other.js": "console.log(1)" },
    entry: "main.js",
    options: { target: "standalone" as const },
  };
  const first = builder.build(request);
  const worker = workers[0]!;
  worker.onmessage({ data: { result: "gc" } });
  expect(await first).toBe("gc");
  expect(await builder.build(request)).toBe("gc");
  expect(worker.postMessage).toHaveBeenCalledOnce();

  const linear = builder.build({ ...request, options: { target: "linear" } });
  expect(worker.postMessage.mock.calls[1]![0].delta.changed).toEqual({});
  const sources = { ...request.sources, "other.js": "console.log(2)" };
  const edited = builder.build({ ...request, sources });
  expect(await linear).toBeUndefined();
  expect(worker.terminate).toHaveBeenCalledOnce();
  const next = workers[1]!;
  expect(next.postMessage.mock.calls[0]![0].delta.changed).toEqual(sources);
  worker.onmessage({ data: { result: "obsolete" } });
  worker.onerror({ message: "too late" });
  next.onmessage({ data: { result: "updated" } });
  expect(await edited).toBe("updated");
  expect(await builder.build({ ...request, sources })).toBe("updated");
  expect(next.postMessage).toHaveBeenCalledOnce();
});
