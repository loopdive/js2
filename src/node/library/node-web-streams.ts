// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) Whether a program needs the web streams of Node's library in place of js2's own, which has fewer classes. */
import type { NodeImport } from "./module-files.js";
import { globalsAsNeeded, needsClass } from "./needed-globals.js";
import { WEB_STREAM_CLASSES, WEB_STREAMS } from "../../shared/contracts/web-stream-names.js";

/** Modules of Node that take or give web streams, and the words of a program that lets them. */
const TAKES_STREAMS = /^(?:stream(?!\/web)|fs)\b/;
const HANDED_OVER = /\b(?:fromWeb|toWeb|readableWebStream|addAbortSignal|finished|Duplex\s*\.\s*from)\b/;

const LACKING: ReadonlySet<string> = new Set(WEB_STREAM_CLASSES.lacking);

/**
 * `imports` without the global streams where js2's own are enough for all files. One program has one class for each name,
 * so that `instanceof` answers the same everywhere.
 */
export const withStreamsAsNeeded = <Import extends NodeImport>(
  imports: readonly Import[],
  texts: readonly string[],
): readonly Import[] =>
  globalsAsNeeded(
    imports,
    WEB_STREAMS,
    (globals, isImported) =>
      isImported ||
      globals.some((taking) => needsClass(taking, LACKING)) ||
      (imports.some(({ id }) => TAKES_STREAMS.test(id)) && texts.some((text) => HANDED_OVER.test(text))),
  );
