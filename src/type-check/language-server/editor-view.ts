// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What an editor shows of a type check, in the terms of the Language Server Protocol.
import type { CheckedPlace, Range, TypeCheck, Unknown } from "../check-types.js";
import type { Lines, Position } from "../lines.js";
import { causeKey, isDeclared, unknownCauses } from "../unknown-causes.js";

interface LspRange {
  readonly start: Position;
  readonly end: Position;
}

export interface Diagnostic {
  readonly range: LspRange;
  readonly severity: (typeof Severity)[keyof typeof Severity];
  readonly source: "js2";
  readonly code: "unknown-type" | "several-types";
  readonly message: string;
  readonly relatedInformation?: readonly {
    readonly location: { readonly uri: string; readonly range: LspRange };
    readonly message: string;
  }[];
}

const Severity = { warning: 2, hint: 4 } as const;
const TYPE_HINT = 1;

const rangeIn = (lines: Lines, { start, end }: Range): LspRange => ({
  start: lines.positionAt(start),
  end: lines.positionAt(end),
});

/**
 * A warning at each name whose type is unknown and at each other place that unknown types come from, and a hint at each
 * name with several types. An expression that is unknown because of one of these gets none: there are too many.
 */
export function diagnosticsOf(uri: string, lines: Lines, check: TypeCheck): Diagnostic[] {
  const names = check.places.filter(isDeclared);
  const marked = new Set(names.flatMap(({ state, start }) => (state === "unknown" ? [start] : [])));
  const uses = new Map(unknownCauses(check).map((cause) => [causeKey(cause), cause.expressions]));
  const unknown = (range: Range, what: string, cause: Unknown): Diagnostic => ({
    range: rangeIn(lines, range),
    severity: Severity.warning,
    source: "js2",
    code: "unknown-type",
    message: `The compiler cannot tell the type of ${what}: ${cause.reason}.`,
    relatedInformation:
      cause.from && cause.from.start !== range.start
        ? [
            {
              location: { uri, range: rangeIn(lines, cause.from) },
              message: `It comes from here, as do ${uses.get(causeKey(cause))} expressions without a known type.`,
            },
          ]
        : undefined,
  });
  return [
    ...names.flatMap((place): Diagnostic[] => {
      const what = describe(place);
      if (place.unknown) return [unknown(place, what, place.unknown)];
      if (place.state !== "several") return [];
      const message = `${what} can have several types: ${place.type}.`;
      const range = rangeIn(lines, place);
      return [
        {
          range,
          severity: Severity.hint,
          source: "js2",
          code: "several-types",
          message: capitalized(message),
        },
      ];
    }),
    ...unknownCauses(check).flatMap((cause) => {
      if (!cause.from || marked.has(cause.from.start)) return [];
      return [unknown(cause.from, `${cause.expressions} expressions that depend on this`, cause)];
    }),
  ];
}

const describe = ({ kind, name }: CheckedPlace): string =>
  kind === "result" ? `the result of ${name ? `\`${name}\`` : "this function"}` : `the ${kind} \`${name}\``;

const capitalized = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

const MAX_HINT = 40;

/** The type behind each name that has a known one, `?` behind the others. */
export function inlayHintsOf(lines: Lines, { places }: TypeCheck, { start, end }: LspRange) {
  const [from, to] = [lines.offsetAt(start), lines.offsetAt(end)];
  return places.flatMap(({ annotationAt: at, state, type }) => {
    if (at === undefined || at < from || at > to || state === "unused") return [];
    const label = state === "unknown" ? "?" : type;
    const isLong = label.length > MAX_HINT;
    return [
      {
        position: lines.positionAt(at),
        label: `: ${isLong ? `${label.slice(0, MAX_HINT)}…` : label}`,
        kind: TYPE_HINT,
        tooltip: isLong ? label : undefined,
      },
    ];
  });
}

/** The type of the innermost place around `position`. */
export function hoverOf(lines: Lines, { places }: TypeCheck, position: Position) {
  const at = lines.offsetAt(position);
  let found: CheckedPlace | undefined;
  for (const place of places)
    if (place.start <= at && at <= place.end && (!found || place.end - place.start <= found.end - found.start))
      found = place;
  return (
    found && {
      contents: { kind: "markdown", value: explain(found, lines) },
      range: rangeIn(lines, found),
    }
  );
}

function explain({ state, type, unknown }: CheckedPlace, lines: Lines): string {
  const intro = "**js2 compiler:**";
  switch (state) {
    case "one":
      return `${intro} \`${type}\``;
    case "several":
      return `${intro} one of \`${type}\``;
    case "unused":
      return `${intro} no value ever gets here, because nothing in this file runs the code`;
    case "unknown": {
      const from = unknown!.from ? `, from line ${lines.positionAt(unknown!.from.start).line + 1}` : "";
      return `${intro} unknown type (${unknown!.reason}${from})${type ? `, among others \`${type}\`` : ""}`;
    }
  }
}
