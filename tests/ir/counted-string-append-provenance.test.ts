// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  createIrCountedStringAppendSiteId,
  irCountedStringAppendSiteIdIsCurrent,
  parseIrCountedStringAppendSiteId,
} from "../../src/ir/strings/counted-string-append-provenance.js";
import {
  createIrClassId,
  createDerivedIrUnitId,
  createIrSourceId,
  createIrUnitId,
  type IrSourceId,
  type IrUnitId,
} from "../../src/ir/identity.js";

function fixture() {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: "entry:main.ts" });
  const otherSourceId = createIrSourceId({ kind: "source", order: 1, sourceKey: "dep%3Avalue.ts" });
  const ownerUnitId = createIrUnitId({
    sourceId,
    lexicalOwnerId: null,
    kind: "top-level-function",
    ordinal: 0,
  });
  const otherOwnerUnitId = createIrUnitId({
    sourceId,
    lexicalOwnerId: null,
    kind: "top-level-function",
    ordinal: 1,
  });
  const foreignOwnerUnitId = createIrUnitId({
    sourceId: otherSourceId,
    lexicalOwnerId: null,
    kind: "top-level-function",
    ordinal: 0,
  });
  const identity = Object.freeze({ sourceId, ownerUnitId, loopStart: 17, loopEnd: 43 });
  return { identity, sourceId, otherSourceId, ownerUnitId, otherOwnerUnitId, foreignOwnerUnitId };
}

function forgedSite(sourceId: string, ownerUnitId: string): string {
  return `ir-counted-string-append-site:v1:${encodeURIComponent(sourceId)}:${encodeURIComponent(
    ownerUnitId,
  )}:0000000000000017:0000000000000043`;
}

function forgedRootUnit(sourceId: string, kind = "top-level-function", ordinal = "0000000000000000"): string {
  return `ir-unit:v1:${encodeURIComponent(sourceId)}:root:${kind}:${ordinal}`;
}

describe("counted string-append site provenance", () => {
  it("round-trips one immutable canonical source/owner/span identity", () => {
    const { identity } = fixture();
    const siteId = createIrCountedStringAppendSiteId(identity);
    const parsed = parseIrCountedStringAppendSiteId(siteId);

    expect(parsed).toEqual(identity);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(irCountedStringAppendSiteIdIsCurrent(siteId, identity)).toBe(true);
    expect(createIrCountedStringAppendSiteId(identity)).toBe(siteId);
  });

  it("round-trips canonical nested-unit and class-member owners", () => {
    const { identity, sourceId, ownerUnitId } = fixture();
    const nestedOwnerUnitId = createIrUnitId({
      sourceId,
      lexicalOwnerId: ownerUnitId,
      kind: "nested-function",
      ordinal: 2,
    });
    const classId = createIrClassId({
      sourceId,
      lexicalOwnerId: null,
      declarationKind: "declaration",
      ordinal: 0,
    });
    const methodOwnerUnitId = createIrUnitId({
      sourceId,
      lexicalOwnerId: classId,
      kind: "class-instance-method",
      ordinal: 0,
    });

    for (const owner of [nestedOwnerUnitId, methodOwnerUnitId]) {
      const nestedIdentity = { ...identity, ownerUnitId: owner };
      const siteId = createIrCountedStringAppendSiteId(nestedIdentity);
      expect(parseIrCountedStringAppendSiteId(siteId)).toEqual(nestedIdentity);
      expect(irCountedStringAppendSiteIdIsCurrent(siteId, nestedIdentity)).toBe(true);
    }
  });

  it("keeps every tuple dimension collision-free", () => {
    const { identity, otherSourceId, otherOwnerUnitId, foreignOwnerUnitId } = fixture();
    const ids = [
      createIrCountedStringAppendSiteId(identity),
      createIrCountedStringAppendSiteId({ ...identity, sourceId: otherSourceId, ownerUnitId: foreignOwnerUnitId }),
      createIrCountedStringAppendSiteId({ ...identity, ownerUnitId: otherOwnerUnitId }),
      createIrCountedStringAppendSiteId({ ...identity, loopStart: identity.loopStart + 1 }),
      createIrCountedStringAppendSiteId({ ...identity, loopEnd: identity.loopEnd + 1 }),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("rejects malformed and noncanonical encodings", () => {
    const { identity } = fixture();
    const canonical = createIrCountedStringAppendSiteId(identity);
    const malformed = [
      "",
      canonical.replace("ir-counted-string-append-site:v1", "ir-counted-string-append-site:v2"),
      canonical.replace("ir-source%3A", "source%3A"),
      canonical.replace("ir-unit%3A", "unit%3A"),
      canonical.replace("%3A", "%3a"),
      canonical.replace(":0000000000000017:", ":17:"),
      canonical.replace(":0000000000000043", ":0000000000000017"),
      canonical.replace(":0000000000000043", ":0000000000000016"),
      `${canonical}:extra`,
      "ir-counted-string-append-site:v1:%E0%A4%A:x:0000000000000001:0000000000000002",
      "ir-counted-string-append-site:v1:ir-source%3Av1%3Ax:ir-unit%3Av1%3Ax:9007199254740992:9007199254740993",
    ];

    for (const value of malformed) {
      expect(parseIrCountedStringAppendSiteId(value), value).toBeUndefined();
      expect(irCountedStringAppendSiteIdIsCurrent(value, identity), value).toBe(false);
    }
    expect(() => createIrCountedStringAppendSiteId({ ...identity, loopStart: -1 })).toThrow(/non-negative/);
    expect(() => createIrCountedStringAppendSiteId({ ...identity, loopStart: 43 })).toThrow(/greater than loopStart/);
  });

  it("rejects forged branded identity prefixes at the factory", () => {
    const { identity } = fixture();
    const derivedOwnerUnitId = createDerivedIrUnitId({
      parentId: identity.ownerUnitId,
      role: "lifted-closure",
      ordinal: 0,
    });

    expect(() => createIrCountedStringAppendSiteId({ ...identity, sourceId: "forged-source" as IrSourceId })).toThrow(
      /sourceId is not a canonical/,
    );
    expect(() => createIrCountedStringAppendSiteId({ ...identity, ownerUnitId: "forged-unit" as IrUnitId })).toThrow(
      /ownerUnitId is not a canonical/,
    );
    expect(() => createIrCountedStringAppendSiteId({ ...identity, ownerUnitId: derivedOwnerUnitId })).toThrow(
      /source-qualified non-derived identity/,
    );
  });

  it("rejects prefixed but structurally noncanonical source and unit identities", () => {
    const { identity } = fixture();
    const sourceId = identity.sourceId as string;
    const ownerUnitId = identity.ownerUnitId as string;
    const shortSourceOrdinal = sourceId.replace(/:([0-9]{16}):/, ":000000000000000:");
    const unsafeSourceOrdinal = sourceId.replace(/:([0-9]{16}):/, ":9007199254740992:");
    const unknownSourceKind = sourceId.replace(":entry:", ":unknown-source:");
    const truncatedSource = sourceId.replace(/:[^:]+$/, "");
    const lowercaseEscapeSource = sourceId.replace("%3A", "%3a");
    const unnecessaryEscapeSource = sourceId.replace("main.ts", "%41main.ts");
    const noncanonicalDecodedUnitSource = ownerUnitId.replace("%3A", "%3a");
    const unnecessarilyEscapedDecodedUnitSource = ownerUnitId.replace("main.ts", "%41main.ts");
    const badNestedUnit = forgedRootUnit(sourceId, "unknown-unit");
    const badNestedClass = `ir-class:v1:${encodeURIComponent(sourceId)}:root:unknown-declaration:0000000000000000`;
    const derivedOwnerUnitId = createDerivedIrUnitId({
      parentId: identity.ownerUnitId,
      role: "lifted-closure",
      ordinal: 0,
    });
    const mutations: readonly (readonly [string, string, string])[] = [
      ["truncated source", truncatedSource, forgedRootUnit(truncatedSource)],
      ["15-digit source ordinal", shortSourceOrdinal, forgedRootUnit(shortSourceOrdinal)],
      [">MAX_SAFE source ordinal", unsafeSourceOrdinal, forgedRootUnit(unsafeSourceOrdinal)],
      ["unknown source kind", unknownSourceKind, forgedRootUnit(unknownSourceKind)],
      ["lowercase source escape", lowercaseEscapeSource, forgedRootUnit(lowercaseEscapeSource)],
      ["unnecessary source escape", unnecessaryEscapeSource, forgedRootUnit(unnecessaryEscapeSource)],
      ["truncated unit", sourceId, ownerUnitId.replace(/:[^:]+$/, "")],
      ["15-digit unit ordinal", sourceId, ownerUnitId.replace(/:[0-9]{16}$/, ":000000000000000")],
      [">MAX_SAFE unit ordinal", sourceId, ownerUnitId.replace(/:[0-9]{16}$/, ":9007199254740992")],
      ["unknown unit kind", sourceId, ownerUnitId.replace(":top-level-function:", ":unknown-unit:")],
      ["noncanonical decoded unit source", sourceId, noncanonicalDecodedUnitSource],
      ["unnecessarily escaped decoded unit source", sourceId, unnecessarilyEscapedDecodedUnitSource],
      ["raw lexical owner", sourceId, ownerUnitId.replace(":root:", ":forged-owner:")],
      [
        "noncanonical nested unit owner",
        sourceId,
        ownerUnitId.replace(":root:", `:${encodeURIComponent(badNestedUnit)}:`),
      ],
      [
        "noncanonical nested class owner",
        sourceId,
        ownerUnitId.replace(":root:", `:${encodeURIComponent(badNestedClass)}:`),
      ],
      ["derived outer unit", sourceId, derivedOwnerUnitId],
    ];

    for (const [label, source, owner] of mutations) {
      const siteId = forgedSite(source, owner);
      expect(parseIrCountedStringAppendSiteId(siteId), label).toBeUndefined();
      expect(
        () =>
          createIrCountedStringAppendSiteId({
            sourceId: source as IrSourceId,
            ownerUnitId: owner as IrUnitId,
            loopStart: 17,
            loopEnd: 43,
          }),
        label,
      ).toThrow();
    }
  });
});
