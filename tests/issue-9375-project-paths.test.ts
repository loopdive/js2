// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getDefaultEnvironment } from "../src/env.js";
import { resolveProject } from "../src/project-resolution.js";

it("resolves each physical path once and follows a replacement symlink on the next build", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9375-")));
  const entry = join(root, "main.js");
  const link = join(root, "dep.js");
  const first = join(root, "first.js"),
    second = join(root, "second.js");
  const paths = vi.spyOn(getDefaultEnvironment().fs!, "realpathSync");
  try {
    writeFileSync(entry, 'import {x} from "./dep.js"; console.log(x);');
    writeFileSync(first, "export const x=1;");
    writeFileSync(second, "export const x=2;");
    symlinkSync(first, link);
    const initial = resolveProject(entry, undefined);
    expect(initial.failures).toEqual([]);
    expect(initial.fileKeys.has(first)).toBe(true);
    expect(paths.mock.calls.filter(([file]) => file === entry)).toHaveLength(1);
    expect(paths.mock.calls.filter(([file]) => file === link)).toHaveLength(1);
    unlinkSync(link);
    symlinkSync(second, link);
    const changed = resolveProject(entry, undefined);
    expect(changed.failures).toEqual([]);
    expect(changed.fileKeys.has(second)).toBe(true);
    expect(changed.fileKeys.has(first)).toBe(false);
  } finally {
    paths.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("rechecks an absent TypeScript candidate ahead of the JavaScript file on the next build", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9375-")));
  const entry = join(root, "main.js");
  const js = join(root, "dep.js");
  const ts = join(root, "dep.ts");
  try {
    writeFileSync(entry, 'import {x} from "./dep.js"; console.log(x);');
    writeFileSync(js, "export const x=1;");
    expect(resolveProject(entry, undefined).fileKeys.has(js)).toBe(true);
    writeFileSync(ts, "export const x=2;");
    const changed = resolveProject(entry, undefined);
    expect(changed.fileKeys.has(ts)).toBe(true);
    expect(changed.fileKeys.has(js)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
