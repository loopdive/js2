// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9187) Work that only a check reads is done only where that check runs, and the tables built faster are the same.
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import * as provenance from "../src/ir/analysis/object-flow/provenance.js";
import { createEmptyModule } from "../src/ir/types.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { generalCategorySpans } from "../src/shared/contracts/regexp-unicode-ranges.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";

vi.mock(import("../src/ir/analysis/object-flow/provenance.js"), async (original) => {
  const module = await original();
  return { ...module, handedTo: vi.fn(module.handedTo) };
});

const atStart = preparedValidationEnabled();
afterEach(() => {
  setPreparedValidation(atStart);
  vi.clearAllMocks();
});

const CALLS_UNKNOWN_CODE = "module2.exports = function (f) { const held = { a: { b: [] } }; f(held); new f(held); };";

describe("#9187 what a call of unknown code gets", () => {
  it("is not collected for the types of a file", () => {
    const file = "./source.js";
    const { entryFile, checker } = analyzeMultiSource({ [file]: CALLS_UNKNOWN_CODE }, file, undefined, {
      allowJs: true,
    });
    knownTypes(entryFile, checker);
    expect(provenance.handedTo).not.toHaveBeenCalled();
  });

  it("is collected for the audit", () => {
    auditSource(`(function (module2) { ${CALLS_UNKNOWN_CODE} })(module);`, false);
    expect(provenance.handedTo).toHaveBeenCalled();
  });
});

describe("#9187 the ledger of a module", () => {
  /** Whether the ledger reads the constant of a function again after its fill, to compare it later. */
  const snapshotsTaken = (): number => {
    const ledger = new PhysicalModuleReservations(createEmptyModule());
    const fn = ledger.reserveFunction("unit:main", "main", { params: [], results: [] });
    ledger.freezeReservations();
    const unread = vi.fn(() => "of no instruction");
    const constant = Object.defineProperty({ op: "f64.const" as const, value: 1 }, "note", {
      enumerable: true,
      get: unread,
    });
    ledger.fillFunction(fn, { locals: [], body: [constant, { op: "drop" }] });
    ledger.seal();
    return unread.mock.calls.length;
  };

  it("takes snapshots only where the layout audit runs", () => {
    setPreparedValidation(true);
    expect(snapshotsTaken()).toBeGreaterThan(0);
    setPreparedValidation(false);
    expect(snapshotsTaken()).toBe(0);
  });
});

describe("#9187 the general categories", () => {
  const CATEGORIES = "Lu Ll Lt Lm Lo Mn Mc Me Nd Nl No Pc Pd Ps Pe Pi Pf Po Sm Sc Sk So Zs Zl Zp Cc Cf Cs Co Cn".split(
    " ",
  );

  it("start a span exactly where the category of a code point changes", () => {
    const tests = CATEGORIES.map((short) => new RegExp(`^\\p{${short}}$`, "u"));
    const expected: number[] = [];
    let before = -1;
    for (let point = 0; point <= 0x10ffff; point++) {
      const text = String.fromCodePoint(point);
      if (before >= 0 && tests[before]!.test(text)) continue;
      before = tests.findIndex((test) => test.test(text));
      expected.push((point << 5) | before);
    }
    expect(generalCategorySpans(CATEGORIES)).toEqual(expected);
  });
});
