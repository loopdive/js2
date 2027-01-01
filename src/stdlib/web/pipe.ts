// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10798) "pipe to" of the Streams Standard (§4.9.1), from a stream of this library to whatever has the methods of a sink. */
import { invalidState } from "./stream-queue.js";
import type { ReadableStream } from "./streams.js";
import { isObject } from "./values.js";

/** A `WritableStream`, of this library or of another. */
export interface Destination {
  readonly locked: boolean;
  getWriter(): WritableStreamDefaultWriter;
}

export interface PipeOptions {
  readonly preventAbort?: boolean;
  readonly preventCancel?: boolean;
  readonly preventClose?: boolean;
  readonly signal?: AbortSignal;
}

interface PipeRequest extends PipeOptions {
  readonly source: ReadableStream;
  readonly destination: Destination;
}

const wrongArgument = (name: string, type: string): TypeError =>
  Object.assign(new TypeError(`The "${name}" argument must be an instance of ${type}.`), {
    code: "ERR_INVALID_ARG_TYPE",
  });

/** What a program asks for, once nothing speaks against it. `name` is what the destination is called in an error. */
export function pipeRequest(
  source: ReadableStream,
  destination: unknown,
  name: string,
  options: PipeOptions | null | undefined,
): PipeRequest {
  if (!isObject(destination) || typeof (destination as Partial<Destination>).getWriter !== "function")
    throw wrongArgument(name, "WritableStream");
  const sink = destination as Destination;
  const { preventAbort, preventCancel, preventClose, signal } = options ?? {};
  if (signal !== undefined && !(isObject(signal) && "aborted" in signal && "addEventListener" in signal))
    throw wrongArgument("options.signal", "AbortSignal");
  if (source.locked) throw invalidState("The ReadableStream is locked");
  if (sink.locked) throw invalidState("The WritableStream is locked");
  return { source, destination: sink, preventAbort, preventCancel, preventClose, signal };
}

/** A failure that `closed` tells too. */
const toldElsewhere = (): void => {};

/** Every chunk goes on when there is room, and the end or the failure of one side reaches the other. */
export function pipe({
  source,
  destination,
  preventAbort,
  preventCancel,
  preventClose,
  signal,
}: PipeRequest): Promise<void> {
  const reader = source.getReader();
  const writer = destination.getWriter();
  let written: Promise<void> | undefined;
  let isEnding = false;
  /** How the destination ended by itself. */
  let sinkEnd: Promise<void> | undefined;

  const copy = (): void => {
    const read = (): void => {
      if (isEnding) return;
      reader.read().then(({ value, done }) => {
        if (done) return;
        written = writer.write(value);
        written.catch(toldElsewhere);
        copy();
      }, toldElsewhere);
    };
    writer.ready.then(read, toldElsewhere);
  };

  return new Promise((resolve, reject) => {
    const abort = (): void => void end(() => [stopSink(signal!.reason), stopSource(signal!.reason)], [signal!.reason]);
    const release = (): void => {
      signal?.removeEventListener("abort", abort);
      writer.releaseLock();
      reader.releaseLock();
    };
    /** The first end counts. `failure` holds the reason where there is one, which can be undefined. */
    const end = async (actions: () => readonly unknown[], failure: readonly unknown[] = []): Promise<void> => {
      if (isEnding) return;
      isEnding = true;
      let reasons = failure;
      try {
        // A read that is already answered writes its chunk within this step.
        await null;
        await written?.catch(toldElsewhere);
        await Promise.all(actions());
      } catch (error) {
        reasons = [error];
      }
      release();
      if (reasons.length > 0) reject(reasons[0]);
      else resolve();
    };
    const stopSink = (reason: unknown): unknown => (preventAbort ? undefined : writer.abort(reason));
    const stopSource = (reason: unknown): unknown => (preventCancel ? undefined : reader.cancel(reason));
    const sinkEnded = (outcome: Promise<void>, reason: unknown): void => {
      sinkEnd = outcome;
      void end(() => [stopSource(reason)], [reason]);
    };

    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort);
    reader.closed.then(
      () => end(() => [preventClose ? undefined : (sinkEnd ?? writer.close())]),
      (reason) => end(() => [stopSink(reason)], [reason]),
    );
    // One step later than a source that had ended before, whose end comes first.
    writer.closed.then().then(
      () => sinkEnded(writer.closed, invalidState("The destination is closed")),
      (reason) => sinkEnded(writer.closed, reason),
    );
    copy();
  });
}
