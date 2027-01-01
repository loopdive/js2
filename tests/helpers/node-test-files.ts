// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { fork, spawnSync } from "node:child_process";
import { on } from "node:events";
import { join } from "node:path";
import type { Row } from "../../scripts/node/tests/summary.mts";
import { REPO_ROOT } from "./repo-paths.js";

/** Reuse the runner's compiler in a child with room for a Node library. */
export async function nodeTestRunner(...library: string[]) {
  const execArgv = ["--max-old-space-size=6144", "--stack-size=4000", "--import", "tsx"];
  const child = fork(join(REPO_ROOT, "tests/helpers/measure-node-test.ts"), library, { cwd: REPO_ROOT, execArgv });
  let sequence = 0;
  // A slow compile can answer after its test timed out. Never hand that answer to a later test.
  async function response(id: number) {
    for await (const [reply] of on(child, "message", { close: ["exit"] })) {
      if (reply.id === id) return reply as { row: Row; phases: string[] };
    }
    throw new Error(`Node measurement process exited before response ${id}`);
  }
  await response(0);
  return {
    close: () => {
      if (child.connected) child.disconnect();
    },
    async compare(root: string, name: string, fresh = false) {
      const id = ++sequence;
      const answer = response(id);
      child.send({ id, root, name, fresh });
      const { row, phases } = await answer;
      const native = spawnSync(process.execPath, [join(root, "test", name)], { encoding: "utf8" });
      if (native.error) throw native.error;
      return { row, phases, exitCode: native.status, stderr: native.stderr };
    },
  };
}

/** Node's `lib/` in a few lines, so that the runner takes these modules for ones it can provide. */
export const LIBRARY = {
  "lib/internal/per_context/primordials.js": `'use strict';
const { apply, bind, call } = Function.prototype;
const uncurryThis = bind.bind(call);
primordials.uncurryThis = uncurryThis;
const applyBind = bind.bind(apply);
primordials.applyBind = applyBind;
const varargsMethods = [];`,
  "lib/process.js": "module.exports = process;",
  "lib/path.js": "exports.sep = '/';",
  "lib/test.js": "exports.test = () => {};",
  "lib/internal/events/symbols.js": "",
  "lib/events.js": "exports.once = async (emitter) => { emitter.once(); };",
  "lib/timers.js": "exports.later = () => queueMicrotask(() => internalBinding('timers'));",
  "lib/internal/process/per_thread.js": "",
  "lib/cluster.js": "module.exports = require(`internal/cluster/${process.env.NODE_UNIQUE_ID}`);",
  "lib/punycode.js": "process.binding('deprecated');",
  "lib/wasi.js": "if (process.title !== undefined) exports.WASI = class {};",
  "lib/util.js": "exports.inspector = () => process.features.inspector;",
  "lib/internal/util/comparisons.js": "",
  "lib/internal/process/warning.js": "",
};

/** ES entries always load process and start its task queues, even without an explicit import. */
export const ES_LIBRARY = {
  ...LIBRARY,
  "lib/internal/process/task_queues.js": "exports.setupTaskQueue = () => {};",
};
