// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { selectClang, profileReader } from "../src/native/clang.js";
import { stableProfileNames } from "../src/native/execution-profile.js";
import { llvmObjectStore } from "../src/native/llvm-objects.js";

it("keys LLVM objects by the contents of exactly one effective profile", () => {
  const dir = mkdtempSync(join(tmpdir(), "js2-profile-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "training.profdata");
  const other = join(dir, "another profile.profdata");
  const saved = new Map<string, Uint8Array>();
  const directory = { read: (k: string) => saved.get(k), write: (k: string, v: Uint8Array) => saved.set(k, v) };
  const clang = selectClang(process.env.CC?.trim());
  const use = (path: string) => `-fprofile-use=${path}`;
  const open = (...args: string[]) =>
    llvmObjectStore(directory, { ...clang, flags: [...stableProfileNames, ...args, "-c"] });
  const unit = [["same IR"], "profile-use:program.ll"] as const;
  const object = Buffer.from("object A");

  const reader = profileReader(clang);
  const [tool, ...prefix] = existsSync(reader) ? [reader] : reader.split(/\s+/);
  function profile(path: string, count: number) {
    const text = join(dir, "counts.txt");
    writeFileSync(text, `:ir\nexample\n24\n1\n${count}\n`);
    execFileSync(tool!, [...prefix, "merge", "-o", path, text]);
    expect(
      execFileSync(tool!, [...prefix, "show", "--counts", "--function=example", path], { encoding: "utf8" }),
    ).toContain(`Block counts: [${count}]`);
  }
  profile(file, 17);
  profile(other, 17);
  const first = open(use(file));
  ok(first);
  first.write(...unit, object);
  expect(open(use(other))?.read(...unit)).toEqual(object);

  profile(file, 5);
  const changed = open(use(file));
  ok(changed);
  expect(changed.read(...unit)).toBeUndefined();
  changed.write(...unit, Buffer.from("object B"));
  profile(file, 17);
  expect(open(use(file))?.read(...unit)).toEqual(object);

  expect(open(use(file), use(file))).toBeUndefined();
  expect(open(use(file), use(other))).toBeUndefined();
  expect(open(use(file), "-Xclang", `-fprofile-instrument-use-path=${other}`)).toBeUndefined();
});
