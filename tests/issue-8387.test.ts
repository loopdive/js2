// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const LOCK_TAKEN = 'echo "Lock acquired (PID $$)"\n';
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "test262-lock-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const lockDir = () => join(root, "js2wasm-test262.lockdir");
const lockFile = () => join(root, "js2wasm-test262.lock");

/** Runs the script up to the point where it holds the lock, on the branch for machines without flock. */
function run() {
  const script = readFileSync(resolve("scripts/run-test262-vitest.sh"), "utf8");
  expect(script).toContain(LOCK_TAKEN);
  const text = script
    .replaceAll("/tmp/js2wasm-test262.lock", lockFile())
    .replace("if command -v flock >/dev/null 2>&1; then", "if false; then")
    .replace(LOCK_TAKEN, `${LOCK_TAKEN}[ -d "$LOCKDIR" ] && echo held\nexit 0\n`);
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts", "run.sh"), text);
  return spawnSync("bash", [join(root, "scripts", "run.sh")], { encoding: "utf8", cwd: root });
}

it("leaves the active run's lock in place when it is refused", () => {
  mkdirSync(lockDir());
  writeFileSync(lockFile(), `${process.pid}\n`);
  const refused = run();
  expect(refused.stdout).toContain(`in progress (pid ${process.pid})`);
  expect(refused.status).toBe(1);
  expect(existsSync(lockDir())).toBe(true);
  expect(readFileSync(lockFile(), "utf8").trim()).toBe(String(process.pid));
});

it("releases the lock it took itself", () => {
  const owner = run();
  expect(owner.stdout).toContain("held");
  expect(owner.status).toBe(0);
  expect(existsSync(lockDir())).toBe(false);
});
