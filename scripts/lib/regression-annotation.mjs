// (#7551) Title of the error annotation in which the IR current-edition gate
// names its regressed tests (scripts/test262-edition-scope.ts writes it) and
// which auto-park copies into its park comment
// (scripts/auto-park-merge-group-failure.mjs reads it). One definition, so the
// writer and the reader cannot drift apart.
export const REGRESSION_ANNOTATION_TITLE = "test262 regressions (#7551)";

// (#8967) Title of the annotation that says which queued PR lost which tests: a
// JSON array of `{pr, commit, files}` (scripts/test262-blame-queue-entry.mjs
// writes it, auto-park reads it).
export const BLAME_ANNOTATION_TITLE = "test262 regressions by queue entry (#8967)";

/** One GitHub annotation, an `error`, `warning` or `notice`; `text` may span lines. */
export function annotation(level, title, text) {
  return `::${level} title=${title}::${text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`;
}

export const errorAnnotation = (title, text) => annotation("error", title, text);
