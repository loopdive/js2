// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10925: `node:worker_threads` in a program for Node that is no command, which has one thread alone. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { withThreadlessModule } from "../src/compiler/worker-programs.js";
import { resolveProject } from "../src/project-resolution.js";
import { answersAsNode } from "./helpers/cases-as-node.js";

const refused = (body: string): string => `const error = (() => { try { ${body}; } catch (error) { return error; } })();
  return [error.name, error.code, error.message];`;

it("answers as Node does", { timeout: 300_000 }, () =>
  answersAsNode(
    {
      thread: `return [threads.isMainThread, threads.parentPort, threads.workerData, threads.threadId, threads.isInternalThread,
        threads.resourceLimits, threads.threadName, threads.SHARE_ENV.toString()];`,
      classes: `return [threads.MessageChannel === MessageChannel, threads.MessagePort === MessagePort, typeof threads.Worker];`,
      receives: `const { port1, port2 } = new threads.MessageChannel(); port1.postMessage({ x: 1 }); port1.postMessage(undefined);
        const taken = [1, 2, 3].map(() => threads.receiveMessageOnPort(port2)); port1.close();
        return [taken[0], "message" in taken[1], taken[2] === undefined, threads.receiveMessageOnPort(port2) === undefined];`,
      noPort: refused("threads.receiveMessageOnPort({})"),
      uncloneable: `const kept = {}, map = new Map([[1, 2]]); threads.markAsUncloneable(kept); threads.markAsUncloneable(map); threads.markAsUncloneable(1);
        return [await errorOf(() => structuredClone([kept])), structuredClone(map).get(1)];`,
      uncloneableError: refused("const kept = {}; threads.markAsUncloneable(kept); structuredClone(kept)"),
      untransferable: `const bytes = new ArrayBuffer(2); threads.markAsUntransferable(bytes);
        return [threads.isMarkedAsUntransferable(bytes), threads.isMarkedAsUntransferable({}), threads.isMarkedAsUntransferable(null),
          await errorOf(() => structuredClone(1, { transfer: [bytes] })), structuredClone(bytes).byteLength, bytes.byteLength];`,
      environment: `const none = threads.getEnvironmentData("a"); threads.setEnvironmentData("a", { b: 1 }); const some = threads.getEnvironmentData("a").b;
        threads.setEnvironmentData("a", undefined); return [none === undefined, some, threads.getEnvironmentData("a") === undefined];`,
    },
    `const threads = require("node:worker_threads");`,
  ),
);

const root = mkdtempSync(join(tmpdir(), "js2-threadless-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("links every file of a program for Node", () => {
  writeFileSync(join(root, "child.cjs"), `exports.load = () => require("worker_threads").markAsUncloneable;`);
  writeFileSync(join(root, "main.cjs"), `exports.same = require("./child.cjs").load();`);
  const { program, failures } = resolveProject(join(root, "main.cjs"), { target: "standalone", platform: "node" });
  expect(failures).toEqual([]);
  const files = Object.values(withThreadlessModule(program.files)).join("\n");
  expect(files).toContain("__js2wasm_threadless");
  expect(files).not.toMatch(/from\s*["'](node:)?worker_threads/);
});
