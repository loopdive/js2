// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4365) `$262.agent` on the Prepared path: agents compiled ahead as generators (tests/test262-agent-programs.ts),
// run by the host's scheduler (scripts/test262-agent-runtime.js) over the realm's waiters. Each Test262 file gets the
// verdict Node gives with real agents (worker threads, tests/helpers/test262-node-agents.cjs).

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { drainAndCaptureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { agentProgramsSource } from "./test262-agent-programs.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";

const ATOMICS = join(import.meta.dirname, "../test262/test/built-ins/Atomics");
const NODE_AGENTS = join(import.meta.dirname, "helpers/test262-node-agents.cjs");
const scratch = mkdtempSync(join(tmpdir(), "issue-4365-"));

/** The number of compiled programs of a body that starts `text` (a template literal's source). */
const programs = (text: string) =>
  agentProgramsSource(`const N = 1;\n$262.agent.start(${text});`).split("function* (").length - 1;

describe("#4365 agent texts as programs with numeric holes", () => {
  it("writes the broadcast callback as a generator whose Atomics calls yield", () => {
    const source = agentProgramsSource(
      "const N = 2;\n$262.agent.start(`$262.agent.receiveBroadcast(function (sab) {\n" +
        "  const a = new Int32Array(sab);\n  Atomics.add(a, ${N}, 1);\n  $262.agent.report(Atomics.wait(a, 0, 0));\n});`);",
    );
    expect(source).toContain('["$262.agent.receiveBroadcast(function (sab)');
    expect(source).toContain("function* ($262, __js2wasm_agent, __js2wasm_hole_0)");
    expect(source).toContain("receiveBroadcast(function* (sab)");
    expect(source).toContain("(yield, Atomics.add(a, __js2wasm_hole_0, 1));");
    expect(source).toContain("$262.agent.report((yield* __js2wasm_agent.wait(a, 0, 0)));");
  });

  it("admits a hole only where a numeric literal reads as the same value", () => {
    expect(programs("`$262.agent.report(${N} + 1);`")).toBe(1);
    expect(programs("`var x = [${N}];`")).toBe(1);
    expect(programs("`${N}.toString();`")).toBe(0);
    expect(programs("`var ${N} = 1;`")).toBe(0);
    expect(programs("`x = 1; ${N} = x;`")).toBe(0);
    expect(programs("`$262.agent.report('${N}');`")).toBe(0);
    expect(programs("`$262.agent.report(${N} ** 2);`")).toBe(0);
  });

  it("refuses an agent that suspends where no generator is, or depends on being a script", () => {
    expect(programs("`const wait = Atomics.wait; wait(a, 0, 0);`")).toBe(0);
    expect(programs("`function f() { Atomics.load(a, 0); }`")).toBe(0);
    expect(programs("`Atomics.waitAsync(a, 0, 0);`")).toBe(0);
    expect(programs("`$262.agent.receiveBroadcast((sab) => {});`")).toBe(0);
    expect(programs("`this.x = 1;`")).toBe(0);
    expect(programs("`var yield = 1;`")).toBe(0);
    expect(programs("`function f() { return this; } f();`")).toBe(1);
  });
});

/** The verdict of `body` on the Prepared path: `pass`, or `fail` with the message of what it threw. */
async function preparedVerdict(body: string): Promise<string> {
  const meta = parseMeta(body);
  const caught = "try {\n" + body + "\n} catch (error) { print('fail ' + error); }";
  const { source } = assembleOriginalHarness(body, meta).primary;
  const result = await compile(source.slice(0, source.length - body.length) + caught, {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    deferTopLevelInit: true,
    fileName: "test.js",
    scriptGoal: true,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = instantiatePreparedArtifact(result);
  (instance.exports.__module_init as () => void)();
  const printed: string[] = [];
  drainAndCaptureNativeStdout(instance.exports, [], (line: string) => printed.push(line));
  return printed.find((line) => line.startsWith("fail ")) ?? "pass";
}

/** The verdict of `body` on Node with worker-thread agents. */
function nodeVerdict(name: string, body: string): string {
  const file = join(scratch, name.replaceAll("/", "_"));
  writeFileSync(file, body);
  return execFileSync(process.execPath, [NODE_AGENTS, file], { encoding: "utf8", timeout: 60_000 }).trim();
}

const verdict = (line: string) => (line === "pass" ? "pass" : "fail");

describe("#4365 Atomics agent tests agree with Node", () => {
  const cases: [string, (body: string) => string][] = [
    ["notify/notify-in-order.js", (body) => body],
    ["wait/false-for-timeout-agent.js", (body) => body],
    ["wait/waiterlist-order-of-operations-is-fifo.js", (body) => body],
    ["wait/bigint/value-not-equal.js", (body) => body],
    [
      "notify/notify-in-order.js (reversed order)",
      (body) => body.replace("notified.join('')", "notified.reverse().join('')"),
    ],
    ["wait/false-for-timeout-agent.js (woken)", (body) => body.replace("'timed-out',", "'ok',")],
  ];
  for (const [name, change] of cases) {
    it(name, { timeout: 120_000 }, async () => {
      const body = change(readFileSync(join(ATOMICS, name.split(" ")[0]!), "utf8"));
      const expected = nodeVerdict(name, body);
      expect(verdict(await preparedVerdict(body))).toBe(verdict(expected));
      expect(verdict(expected)).toBe(name.includes("(") ? "fail" : "pass");
    });
  }
});
