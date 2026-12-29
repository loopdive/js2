// #10395 — a Codex PR that failed in the merge queue is reported, and given to another agent after a week.

import { describe, expect, it } from "vitest";
import { MARKER } from "../scripts/auto-park-merge-group-failure.mjs";
import { parkedAt, report } from "../scripts/parked-codex-prs.mjs";

const REPO = "loopdive/js2";
const day = (n: number) => Date.UTC(2026, 11, n);
const comment = (n: number, body: string, login = "github-actions[bot]") => ({
  created_at: new Date(day(n)).toISOString(),
  body,
  user: { login },
});

describe("#10395 parked Codex PRs", () => {
  it("dates a PR by its last park", () => {
    expect(parkedAt([comment(1, `${MARKER}\nred`), comment(3, `${MARKER}\nred`), comment(5, "ok")])).toBe(day(3));
  });

  it("leaves out a PR that somebody else holds, also when a comment quotes the marker", () => {
    expect(parkedAt([])).toBeNull();
    expect(parkedAt([comment(1, `${MARKER}\nred`, "someone")])).toBeNull();
  });

  it("gives a PR away after seven days, not before", () => {
    const text = report(
      [
        { number: 11, since: day(1) },
        { number: 12, since: day(1) + 1 },
      ],
      day(8),
      REPO,
    )!;
    const [due, waiting] = text.split("**Only wait:**");
    expect(due).toContain(`https://github.com/${REPO}/pull/11, waiting since 2026-12-01`);
    expect(due).not.toContain("/pull/12");
    expect(waiting).toContain("/pull/12");
  });

  it("names no empty section and says nothing when nothing is parked", () => {
    expect(report([{ number: 11, since: day(1) }], day(2), REPO)).not.toContain("Take over");
    expect(report([], day(1), REPO)).toBeNull();
  });
});
