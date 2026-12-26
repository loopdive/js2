// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What an editor shows of a type check, in the terms of the Language Server Protocol.
import type { CheckedPlace, FilePlace, Range, TypeCheck, Unknown } from "../check-types.js";
import { Lines, type Position } from "../lines.js";
import { causeKey, isDeclared, unknownCauses } from "../unknown-causes.js";

interface LspRange {
  readonly start: Position;
  readonly end: Position;
}

export interface Diagnostic {
  readonly range: LspRange;
  readonly severity: (typeof Severity)[keyof typeof Severity];
  readonly source: "js2";
  readonly code: "unknown-type" | "guessed-type" | "several-types";
  readonly message: string;
  readonly relatedInformation?: readonly {
    readonly location: { readonly uri: string; readonly range: LspRange };
    readonly message: string;
  }[];
}

/** One file of a checked program. */
export interface View {
  readonly lines: Lines;
  readonly check: TypeCheck;
  /** The file that the place is in, as the editor names it. */
  fileOf(place: FilePlace): {
    readonly uri: string;
    readonly text: string;
    readonly isOther: boolean;
  };
}

const Severity = { warning: 2, information: 3, hint: 4 } as const;
const TYPE_HINT = 1;

const rangeIn = (lines: Lines, { start, end }: Range): LspRange => ({
  start: lines.positionAt(start),
  end: lines.positionAt(end),
});

/** What a guess rests on. */
const GUESS = "holds for as long as other code uses the exports as this program does";

/**
 * A warning at each name whose type is unknown, which is only an information where there is a guess, a warning at each
 * other place that unknown types come from, and a hint at each name with several types. An expression that is unknown
 * because of one of these gets none: there are too many.
 */
export function diagnosticsOf({ lines, check, fileOf }: View): Diagnostic[] {
  const names = check.places.filter(isDeclared);
  const marked = new Set(names.flatMap(({ unknown, start }) => (unknown ? [start] : [])));
  const uses = new Map(unknownCauses(check).map((cause) => [causeKey(cause), cause.expressions]));
  const locationOf = (from: FilePlace) => {
    const { uri, text, isOther } = fileOf(from);
    return { uri, range: rangeIn(isOther ? new Lines(text) : lines, from) };
  };
  const isElsewhere = (from: FilePlace, start: number): boolean => fileOf(from).isOther || from.start !== start;
  /** Where the unknown value comes from, unless that is at `start`. */
  const origin = (cause: Unknown, start: number): Diagnostic["relatedInformation"] => {
    if (!cause.from || !isElsewhere(cause.from, start)) return undefined;
    const count = uses.get(causeKey(cause));
    const others = count ? `, as do ${count} expressions without a known type` : "";
    return [
      {
        location: locationOf(cause.from),
        message: `It comes from here${others}.`,
      },
    ];
  };
  const unknown = (range: Range, what: string, cause: Unknown): Diagnostic => ({
    range: rangeIn(lines, range),
    severity: Severity.warning,
    source: "js2",
    code: "unknown-type",
    message: `The compiler cannot tell the type of ${what}: ${cause.reason}.`,
    relatedInformation: origin(cause, range.start),
  });
  const ofName = (place: CheckedPlace): Diagnostic[] => {
    const { state, type, unknown: cause, start } = place;
    const what = describe(place);
    const range = rangeIn(lines, place);
    switch (state) {
      case "unknown":
        return [unknown(place, what, cause!)];
      case "guessed": {
        const message = `The compiler can only guess that ${what} is \`${type}\`: ${cause!.reason}. The guess ${GUESS}.`;
        const relatedInformation = origin(cause!, start);
        return [
          {
            range,
            severity: Severity.information,
            source: "js2",
            code: "guessed-type",
            message,
            relatedInformation,
          },
        ];
      }
      case "several": {
        const message = capitalized(`${what} can have several types: ${type}.`);
        return [
          {
            range,
            severity: Severity.hint,
            source: "js2",
            code: "several-types",
            message,
          },
        ];
      }
      default:
        return [];
    }
  };
  return [
    ...names.flatMap(ofName),
    ...unknownCauses(check).flatMap((cause) => {
      if (!cause.from || fileOf(cause.from).isOther || marked.has(cause.from.start)) return [];
      return [unknown(cause.from, `${cause.expressions} expressions that depend on this`, cause)];
    }),
  ];
}

const describe = ({ kind, name }: CheckedPlace): string =>
  kind === "result" ? `the result of ${name ? `\`${name}\`` : "this function"}` : `the ${kind} \`${name}\``;

const capitalized = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

const MAX_HINT = 40;

/** The type behind each name that has a known or guessed one, `?` behind the others. */
export function inlayHintsOf({ lines, check: { places } }: View, { start, end }: LspRange) {
  const [from, to] = [lines.offsetAt(start), lines.offsetAt(end)];
  return places.flatMap(({ annotationAt: at, state, type }) => {
    if (at === undefined || at < from || at > to || state === "unused") return [];
    const label = state === "unknown" ? "?" : type;
    const isLong = label.length > MAX_HINT;
    return [
      {
        position: lines.positionAt(at),
        label: `: ${isLong ? `${label.slice(0, MAX_HINT)}…` : label}${state === "guessed" ? " (guess)" : ""}`,
        kind: TYPE_HINT,
        tooltip: isLong ? label : undefined,
      },
    ];
  });
}

/** The type of the innermost place around `position`. */
export function hoverOf(view: View, position: Position) {
  const { lines, check } = view;
  const { places } = check;
  const at = lines.offsetAt(position);
  let found: CheckedPlace | undefined;
  for (const place of places)
    if (place.start <= at && at <= place.end && (!found || place.end - place.start <= found.end - found.start))
      found = place;
  return (
    found && {
      contents: { kind: "markdown", value: explain(found, view) },
      range: rangeIn(lines, found),
    }
  );
}

const reasonOf = ({ reason, from }: Unknown, view: View): string =>
  from ? `${reason}, from ${originOf(from, view)}` : reason;

function originOf(from: FilePlace, { lines, fileOf }: View): string {
  const { text, isOther } = fileOf(from);
  const { line } = (isOther ? new Lines(text) : lines).positionAt(from.start);
  return isOther ? `${from.file}, line ${line + 1}` : `line ${line + 1}`;
}

function explain({ state, type, unknown }: CheckedPlace, view: View): string {
  const intro = "**js2 compiler:**";
  switch (state) {
    case "one":
      return `${intro} \`${type}\``;
    case "several":
      return `${intro} one of \`${type}\``;
    case "guessed":
      return `${intro} \`${type}\`, a guess that ${GUESS} (${reasonOf(unknown!, view)})`;
    case "unused":
      return `${intro} no value ever gets here, because nothing in this program runs the code`;
    case "unknown":
      return `${intro} unknown type (${reasonOf(unknown!, view)})${type ? `, among others \`${type}\`` : ""}`;
  }
}
