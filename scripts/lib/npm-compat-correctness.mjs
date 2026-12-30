// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4127) The npm-compat CORRECTNESS axis.
 *
 * `compile.success` and `validation.validates` answer "did a valid module come
 * out". Neither answers "does it compute the right thing", and a reader sees
 * one row per package and reasonably reads a green one as "works".
 *
 * A matching sample says only what happened on those inputs. An upstream
 * suite can also score a case which never ran, for example when its module
 * failed to compile. Keep it in the denominator, and distinguish that gap
 * from a wrong result.
 *
 * The oracle stays "run it in native node right now" (see the dogfood
 * harnesses). Nothing here reads an expected value from a committed pin — the
 * `shasum`/`integrity` fields are npm-registry hashes of the INPUT tarball, and
 * that must stay true, or a miscompile could be ratified into the repo.
 */

/** @typedef {{ kind: string, status?: string, reason?: string|null, passed: number|null, total: number|null, executed?: number|null, cases?: { error?: string }[] }} TestsField */

/**
 * Derive a package's correctness verdict from the `tests` field the dogfood
 * harnesses produce.
 *
 * @param {(TestsField & { packageApiWorkload?: Partial<TestsField> })|null|undefined} tests
 * @param {{ compiles?: boolean }} [context]
 * @returns {{ status: "verified"|"divergent"|"unverified", passed?: number, total?: number, reason?: string }}
 */
export function correctnessVerdict(tests, context = {}) {
  const primary = workloadVerdict(tests, context);
  if (primary.status === "divergent" || !tests?.packageApiWorkload) return primary;
  // Keep the two denominators separate. A failed API comparison can disprove
  // a passing suite, while a blocked comparison supplies no score.
  const api = workloadVerdict(tests.packageApiWorkload, context);
  return api.status === "divergent" ? { ...api, reason: `API check — ${api.reason}` } : primary;
}

function workloadVerdict(tests, context) {
  if (!tests || typeof tests !== "object") {
    return {
      status: "unverified",
      reason:
        context.compiles === false
          ? "package does not compile, so no workload could run"
          : "no differential workload — compile/validation only; correctness is unknown",
    };
  }
  if (tests.status && tests.status !== "measured") {
    return {
      status: "unverified",
      reason:
        tests.reason ?? `workload '${tests.kind ?? "unknown"}' was ${tests.status}; no compiled result was measured`,
    };
  }
  const { passed, total } = tests;
  if (typeof passed !== "number" || typeof total !== "number") {
    return { status: "unverified", reason: `workload '${tests.kind ?? "unknown"}' reported no pass/total counts` };
  }
  if (total <= 0) {
    return { status: "unverified", reason: `workload '${tests.kind ?? "unknown"}' ran zero operations` };
  }
  const missing = Number.isSafeInteger(tests.executed) ? total - tests.executed : 0;
  if (missing > total - passed) {
    return { status: "unverified", reason: "more passing cases than execution results" };
  }
  if (passed === total) return { status: "verified", passed, total };
  const errors = tests.cases?.filter((input) => input.error !== undefined).length ?? 0;
  const reason =
    missing > 0
      ? `${total - passed} of ${total} scored cases did not pass, ${missing} without an execution result`
      : errors > 0
        ? `${total - passed} of ${total} inputs did not match Node, including ${errors} that threw`
        : `${total - passed} of ${total} operations diverged from native node`;
  return { status: "divergent", passed, total, reason };
}

/**
 * Roll the per-package verdicts up for the summary block.
 *
 * `unverified` packages are COUNTED AND NAMED rather than folded into the
 * compatible set — a reader must be able to see how much of the corpus carries
 * no correctness evidence at all.
 *
 * @param {Array<{ name: string, correctness?: { status: string } }>} packages
 */
export function correctnessRollup(packages) {
  const names = { verified: [], divergent: [], unverified: [] };
  for (const pkg of packages) {
    const status = pkg.correctness?.status;
    if (status && Object.hasOwn(names, status)) names[status].push(pkg.name);
  }
  for (const list of Object.values(names)) list.sort();
  return {
    definition: {
      verified: "all scored operations matched native Node on the inputs checked",
      divergent: "at least one scored operation differed from Node, threw or lacked an execution result",
      unverified: "no usable comparison — correctness is UNKNOWN, not confirmed",
    },
    oracle: "native Node executing the same pinned package, computed at run time; never read from a committed pin",
    counts: {
      verified: names.verified.length,
      divergent: names.divergent.length,
      unverified: names.unverified.length,
    },
    verified: names.verified,
    divergent: names.divergent,
    unverified: names.unverified,
  };
}
