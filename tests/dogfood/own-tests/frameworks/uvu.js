// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// uvu: a suite and its tests. Each test gets the suite's context.
import { afterAll, afterEach, beforeAll, beforeEach, register } from "./registry.ts";

export function suite(title, context = {}) {
  const prefix = title ? title + " > " : "";
  const test = (name, body) => register(prefix + name, () => body(context));
  test.only = test;
  test.skip = test.run = () => undefined;
  test.before = (hook) => beforeAll(() => hook(context));
  test.after = (hook) => afterAll(() => hook(context));
  test.before.each = (hook) => beforeEach(() => hook(context));
  test.after.each = (hook) => afterEach(() => hook(context));
  return test;
}

export const test = suite("");
export const exec = () => undefined;
