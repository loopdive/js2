// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6978 (#6708 S6-B) — named host accelerators. Selecting one is a compile
// error since the JS host mode left main (#8110, covered there); what stays
// until the host code goes (#8057 slice 4) is the host-import classifier.

import { describe, expect, it } from "vitest";
import { classifyHostImport } from "../src/host-import-policy.js";
import type { ImportDescriptor, ImportIntent } from "../src/index.js";

function descriptor(name: string, intent: ImportIntent): ImportDescriptor {
  return { module: "env", name, kind: "func", intent };
}

describe("#6978 profile-aware host-import classification", () => {
  it("classifies a selected family as host-accelerator and leaves unselected families alone", () => {
    const regexp = descriptor("RegExp_new", { type: "extern_class", className: "RegExp", action: "new" });
    expect(classifyHostImport(regexp, "javascript")).toMatchObject({ classification: "unknown", ownerIssue: 6979 });
    expect(classifyHostImport(regexp, "javascript", ["date"])).toMatchObject({
      classification: "unknown",
      ownerIssue: 6979,
    });
    expect(classifyHostImport(regexp, "javascript", ["regexp"])).toMatchObject({
      classification: "host-accelerator",
      family: "regexp",
      reason: expect.stringContaining("'regexp' host accelerator"),
    });

    const parse = descriptor("__date_parse_host", { type: "builtin", name: "__date_parse_host" });
    expect(classifyHostImport(parse, "javascript", ["date"])).toMatchObject({
      classification: "host-accelerator",
      family: "date",
    });

    const intl = descriptor("Intl_NumberFormat_new", {
      type: "extern_class",
      className: "NumberFormat",
      action: "new",
      namespacePath: ["Intl"],
    });
    expect(classifyHostImport(intl, "javascript")).toMatchObject({ classification: "platform-capability" });
    expect(classifyHostImport(intl, "javascript", ["intl"])).toMatchObject({
      classification: "host-accelerator",
      family: "intl",
    });

    const trim = descriptor("string_trim", { type: "string_method", method: "trim" });
    expect(classifyHostImport(trim, "javascript", ["js-string"])).toMatchObject({
      classification: "host-accelerator",
      family: "js-string",
    });
    // Families outside the four accelerators never re-classify.
    const map = descriptor("Map_new", { type: "extern_class", className: "Map", action: "new" });
    expect(classifyHostImport(map, "javascript", ["regexp", "date", "intl", "js-string"])).toMatchObject({
      classification: "unknown",
    });
  });
});
