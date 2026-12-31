// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What becomes of a frame of the other end that the rules allow, or do not. */
import type { Connection } from "./connection.js";
import { ERROR, codeOf, type Frame, type FrameDetails } from "./protocol.js";

/** What ends the connection at once, without a word to the other end; the owner gets the number. */
export class Failure extends Error {
  readonly code: number;
  constructor(code: number) {
    super();
    this.code = code;
  }
}

export class Verdicts {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  tell(frame: Frame, details?: FrameDetails): void {
    if (!this.#connection.reader.frame({ ...frame, ...details })) throw new Failure(ERROR.CALLBACK_FAILURE);
  }

  refuseStream(streamId: number, error: number): void {
    this.#connection.reset(streamId, codeOf(error));
    this.tellInvalid(error);
  }

  /** The other end has broken a rule that holds for the whole connection. */
  refuseFrame(error: number, reason?: string): void {
    this.tellInvalid(error);
    this.#connection.terminate(codeOf(error), reason);
  }

  tellInvalid(error: number): void {
    if (!this.#connection.reader.invalidFrame(error)) throw new Failure(ERROR.CALLBACK_FAILURE);
  }
}
