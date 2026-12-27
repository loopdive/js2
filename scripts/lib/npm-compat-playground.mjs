export function summarizePlaygroundFiles(files) {
  return files.reduce(
    (counts, file) => {
      const total = file.total ?? 1;
      const passed = file.passed ?? (file.status === "pass" ? total : 0);
      counts.total += total;
      counts.pass += passed;

      if (file.status === "fail") counts.fail += Math.max(total - passed, 1);
      else if (file.status === "compile_error") counts.compile_error += total;
      else if (file.status === "skip") counts.skip += total;

      return counts;
    },
    { pass: 0, fail: 0, compile_error: 0, skip: 0, total: 0 },
  );
}

// Upstream adapters deliberately keep tests that require browser, DOM, Jest,
// or other host facilities out of the compiler score. Preserve the original
// `harnessIncompatible` field for compatibility, but expose the user-facing
// meaning explicitly so the card can distinguish unavailable infrastructure
// from compiler-quarantined or invalid-module tests. A native-oracle failure is
// not automatically unavailable infrastructure: those tests did run, but
// their expected renderer/oracle behavior could not be reproduced.
function countUnavailableInfrastructure(report) {
  const explicit = report?.extraction?.unavailableInfra;
  if (Number.isFinite(explicit)) return Math.max(0, explicit);
  const counts = report?.extraction?.rejectionCounts;
  if (!counts || typeof counts !== "object") return 0;
  return Object.entries(counts).reduce(
    (total, [reason, count]) => (reason.startsWith("needs-") ? total + (Number.isFinite(count) ? count : 0) : total),
    0,
  );
}

function githubRawSource(source, filePath) {
  if (!source?.repo || !source?.ref || !filePath) return null;
  const match = source.repo.match(/github\.com\/([^/]+)\/([^/#]+?)(?:\.git)?$/);
  if (!match) return null;
  const normalizedFilePath = filePath.replace(/\\/g, "/");
  const path = [source.root && !normalizedFilePath.startsWith(`${source.root}/`) ? source.root : "", normalizedFilePath]
    .filter(Boolean)
    .join("/")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${encodeURIComponent(source.ref)}/${path}`;
}

function suiteSourceFromReport(report, options = {}) {
  const suite = report?.upstreamSuite ?? report?.testSuite ?? null;
  if (!suite?.repo || !suite?.tag) return null;
  return {
    repo: suite.repo,
    ref: suite.commit ?? suite.tag,
    root: options.sourceRoot ?? suite.testDirectory ?? "",
  };
}

function suiteFilePaths(report, options = {}) {
  const suite = report?.upstreamSuite ?? report?.testSuite ?? null;
  const candidates = [
    suite?.testFilePaths,
    suite?.testFiles,
    suite?.selectedFiles,
    report?.compile?.details?.map((entry) => entry.file),
    report?.compile?.files?.map((entry) => entry.file),
    [...new Set((report?.results?.tests ?? []).map((entry) => entry.file))],
  ];
  const paths = candidates.find((value) => Array.isArray(value) && value.length > 0) ?? [];
  const root = options.sourceRoot ?? suite?.testDirectory ?? "";
  return [...new Set(paths.filter((value) => typeof value === "string").map((value) => value.replace(/\\/g, "/")))]
    .map((value) => (root && !value.startsWith(`${root}/`) ? `${root}/${value}` : value))
    .sort();
}

function fileMatches(resultFile, sourceFile) {
  const resultPath = String(resultFile ?? "").replace(/\\/g, "/");
  const sourcePath = String(sourceFile ?? "").replace(/\\/g, "/");
  return resultPath === sourcePath || resultPath.endsWith(`/${sourcePath}`) || sourcePath.endsWith(`/${resultPath}`);
}

function firstResultError(results, compile) {
  for (const result of results.filter((entry) => entry.status !== "harness-incompatible")) {
    const error =
      result.wasmError ??
      result.compiledError ??
      result.compiledMessage ??
      result.runtimeError ??
      result.nativeError ??
      result.nativeMessage ??
      result.skippedReason ??
      result.error;
    if (error) return String(error);
  }
  const compileError =
    compile?.errors?.[0]?.message ??
    compile?.validationError ??
    compile?.runtimeError ??
    compile?.nativeError ??
    compile?.error ??
    compile?.threw;
  return compileError ? String(compileError) : null;
}

function buildSuiteFile(report, sourceFile, source, { singleFile = false } = {}) {
  const tests = (report?.results?.tests ?? []).filter((entry) => fileMatches(entry.file, sourceFile));
  const compile = [...(report?.compile?.details ?? []), ...(report?.compile?.files ?? [])].find((entry) =>
    fileMatches(entry.file, sourceFile),
  );
  // Some adapters retain the native error but replace the case status
  // with the module failure. Only native successes are scored.
  const eligible = tests.filter((entry) => entry.status !== "harness-incompatible" && !entry.nativeError);
  const scored = eligible.length;
  const passed = eligible.filter((entry) => entry.status === "passed" || entry.status === "pass").length;
  const failed = eligible.filter((entry) =>
    [
      "failed",
      "fail",
      "runtime-failed",
      "runtime-shape-failed",
      "trapped",
      "compiled-threw",
      "compiled-parse-threw",
      "compile-failed",
      "divergent",
    ].includes(entry.status),
  ).length;
  const executionTimeout = compile?.timeoutStage === "execution";
  const compileFailed =
    (!executionTimeout && (compile?.success === false || compile?.validates === false)) ||
    tests.some((entry) => entry.status === "compile-failed" || entry.status === "validation-failed");
  const aggregatePassed = Number(report?.results?.passed ?? 0);
  const aggregateTotal = Number(report?.results?.scored ?? report?.results?.total ?? 0);
  const aggregateFailed = Math.max(0, aggregateTotal - aggregatePassed);
  const hasAggregate = singleFile && tests.length === 0 && (aggregateTotal > 0 || aggregateFailed > 0);
  const filePassed = hasAggregate ? aggregatePassed : passed;
  const fileTotal = hasAggregate ? aggregateTotal : scored;
  const fileFailed = hasAggregate ? aggregateFailed : failed;
  const status = compileFailed
    ? "compile_error"
    : fileFailed > 0 || (executionTimeout && scored > 0)
      ? "fail"
      : filePassed > 0
        ? "pass"
        : "skip";
  const error = firstResultError(tests, compile) ?? (hasAggregate ? report?.results?.runtimeError : null);
  const sourceUrl = githubRawSource(source, sourceFile);
  return {
    path: sourceFile,
    status,
    ...(tests.length > 0 || hasAggregate ? { passed: filePassed, total: fileTotal } : {}),
    ...(error ? { error } : {}),
    ...(tests.length > 0 ? { tests: tests.map((entry) => ({ name: entry.name, status: entry.status })) } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };
}

export function buildNpmSuitePlayground(report, options = {}) {
  const source = suiteSourceFromReport(report, options);
  const sourceFiles = suiteFilePaths(report, options);
  if (!source || sourceFiles.length === 0) return null;
  const files = sourceFiles.map((sourceFile) =>
    buildSuiteFile(report, sourceFile, source, { singleFile: sourceFiles.length === 1 }),
  );
  // Keep the entire source inventory visible. An unselected file does
  // not stand for one skipped test, nor does an empty file score a case.
  const countedFiles = files.filter((file) => file.total > 0);
  const summary =
    countedFiles.length || (Array.isArray(report?.results?.tests) && report.results.scored === 0)
      ? summarizePlaygroundFiles(countedFiles)
      : {
          pass: Number(report?.results?.passed ?? 0),
          fail: Math.max(
            0,
            Number(report?.results?.scored ?? report?.results?.total ?? 0) - Number(report?.results?.passed ?? 0),
          ),
          compile_error: report?.compile?.success === false ? files.length : 0,
          skip: 0,
          total: Number(report?.results?.scored ?? report?.results?.total ?? 0),
        };
  return {
    kind: options.kind ?? "upstream-suite",
    label: options.label ?? "original upstream unit tests",
    source: { repo: source.repo, ref: source.ref },
    files,
    summary,
    ...(options.note ? { note: options.note } : {}),
  };
}

export function withTestAccounting(tests) {
  if (!tests || typeof tests !== "object") return tests;
  const { passed, total, status } = tests;
  const measured =
    (!status || status === "measured") &&
    Number.isInteger(passed) &&
    passed >= 0 &&
    Number.isInteger(total) &&
    total > 0 &&
    passed <= total;
  return {
    ...tests,
    ...(measured && tests.passRatePct == null ? { passRatePct: Number(((passed / total) * 100).toFixed(1)) } : {}),
    unavailableInfra: Number.isFinite(tests.unavailableInfra) ? tests.unavailableInfra : 0,
  };
}

// A registration site can produce many cases. The native oracle determines
// which registered cases can be scored. Files without a result are separate.
export function upstreamSuiteEvidence(report, label, sourceIssue) {
  const { upstreamSuite: pin, extraction, results, summary } = report;
  const total = results?.scored ?? null;
  const admitted = extraction?.testsRegistered ?? extraction?.admitted ?? null;
  return {
    tests: withTestAccounting({
      kind: "upstream-suite",
      passed: results?.passed ?? null,
      total,
      passRatePct: null,
      admitted,
      // Failing to compile can still contribute to scored. It does not
      // prove a callback ran. A passing case does.
      executed:
        results?.executed ??
        (total > 0 && total === results?.passed && !summary?.implementationInvalidTests ? total : null),
      upstreamTestsSeen: pin?.registrationSites ?? extraction?.upstreamTestsSeen ?? admitted ?? total,
      harnessIncompatible: extraction?.nativeFailed ?? results?.harnessIncompatible ?? results?.nativeFailed ?? null,
      unavailableInfra: countUnavailableInfrastructure(report),
      filesWithoutResult: extraction?.filesWithoutResult ?? summary?.filesWithoutResult ?? null,
      registrationSites: pin?.registrationSites ?? null,
      ...(summary?.implementationInvalidTests != null
        ? { implementationInvalidTests: summary.implementationInvalidTests }
        : {}),
      sourceIssue,
      upstreamPin: { repo: pin?.repo ?? null, tag: pin?.tag ?? null, commit: pin?.commit ?? null },
    }),
    playground: buildNpmSuitePlayground(report, { label }),
  };
}
