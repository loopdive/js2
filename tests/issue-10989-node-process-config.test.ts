// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { libraryText, wholeModules } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";

function guest(...modules: string[]) {
  const text = libraryText(SHIPPED_LIBRARY, wholeModules(["process", ...modules]), () => false);
  const gaps: string[] = [];
  const load = runInNewContext(`(${text})`)(gaps, "/");
  const guestProcess = load("process");
  expect(gaps).toEqual([]);
  return guestProcess;
}

it("protects the build configuration while keeping the process property configurable", () => {
  const p = guest();
  expect(Object.getOwnPropertyDescriptor(p, "config")).toMatchObject({
    configurable: true,
    enumerable: true,
    writable: false,
  });
  const { config } = p;
  const { variables } = config;
  for (const value of [config, config.target_defaults, variables, variables.node_builtin_shareable_builtins]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
  expect(Reflect.set(config, "variables", 42)).toBe(false);
  expect(Reflect.set(variables, "node_shared_openssl", true)).toBe(false);
  expect(variables).toMatchObject({
    node_shared_openssl: false,
    node_without_node_options: true,
    node_use_node_code_cache: false,
    node_use_node_snapshot: false,
    node_builtin_shareable_builtins: [],
    node_use_quic: false,
    icu_small: false,
    v8_enable_i18n_support: 0,
    host_arch: "x64",
    target_arch: p.arch,
    node_module_version: 137,
    shlib_suffix: "so.137",
  });
  expect(String(variables.node_module_version)).toBe(p.versions.modules);
});

it("reports the pinned release and only advertises OpenSSL with crypto", () => {
  expect(guest().versions.openssl).toBeUndefined();
  const p = guest("crypto");
  expect(p.versions.openssl).toBe("3.5.10");
  expect(p.version).toBe("v" + p.versions.node);
  expect(p.release).toEqual({
    name: "node",
    lts: "Krypton",
    sourceUrl: "https://nodejs.org/download/release/v24.24.0/node-v24.24.0.tar.gz",
    headersUrl: "https://nodejs.org/download/release/v24.24.0/node-v24.24.0-headers.tar.gz",
  });
  for (const object of [p.versions, p.release]) {
    expect(Object.isExtensible(object)).toBe(true);
    for (const key of Object.keys(object)) {
      expect(Object.getOwnPropertyDescriptor(object, key)).toMatchObject({ writable: false, configurable: true });
    }
  }
});
