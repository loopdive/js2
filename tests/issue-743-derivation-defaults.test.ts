// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#743) The derivation-flag family's DEFAULT and its token spelling.
 *
 * These flags shipped default-OFF and were flipped default-ON on 2026-08-08
 * ("derive types always; consumers arrive later"). The flip inverts what
 * "unset" means, which is exactly the kind of change that rots silently: a test
 * that establishes its flag-off baseline by DELETING the variable keeps passing
 * while quietly testing the flag-ON path on both sides of its own A/B. Several
 * suites in this family did that; they now spell `"0"`.
 *
 * This file is the pin for the spelling itself. It is deliberately cheap (no
 * compiles) so it can be the thing that fails first and unambiguously if anyone
 * re-inverts a default or hand-rolls a fourth copy of the token rule.
 */
import { describe, expect, it } from "vitest";
import { derivationFlagEnabled } from "../src/derivation-flags.js";

describe("#743 — derivation flag defaults (flipped ON 2026-08-08)", () => {
  it("token rule: only 0/off/empty disable; case-insensitive and whitespace-trimmed", () => {
    // Disabling spellings — the one-variable revert this family promises.
    for (const off of ["0", "off", "OFF", "Off", "", "  ", " 0 ", "\toff\n"]) {
      expect(derivationFlagEnabled(off), `${JSON.stringify(off)} must disable`).toBe(false);
    }
    // Everything else enables, INCLUDING typos. Boolean-shaped on purpose:
    // there is no numeric knob here, so a malformed value cannot half-enable
    // anything — it merely fails to disable, which is the safe direction for a
    // flag whose OFF position exists as an escape hatch.
    for (const on of [undefined, "1", "true", "yes", "on", "2", "ofF!", "false"]) {
      expect(derivationFlagEnabled(on), `${JSON.stringify(on)} must enable`).toBe(true);
    }
  });
});
