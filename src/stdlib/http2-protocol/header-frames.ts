// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** HEADERS and PUSH_PROMISE with their continuations: which streams they begin, and whether their fields are right. */
import { ByteQueue } from "../bytes/byte-queue.js";
import { uint32At } from "./bytes.js";
import type { Connection } from "./connection.js";
import { HeaderError } from "./header-error.js";
import type { HeaderReader } from "./header-reader.js";
import { BROKEN, TAKEN } from "./message-rules.js";
import {
  CODE,
  ERROR,
  FLAG,
  FRAME,
  FRAME_NAMES,
  HEADERS_OF,
  LAST_STREAM,
  PRIORITY_SIZE,
  SETTING,
  type Frame,
} from "./protocol.js";
import { CLOSING, OPENED, OPENING, RESERVED, type Stream } from "./stream.js";
import { Failure, type Verdicts } from "./verdicts.js";

const MOST_CONTINUATIONS = 8;

type HeaderFrame = Frame & { readonly kind: number; readonly promisedId: number };

/** A frame with headers, until all its continuations are there. */
interface HeaderBlock {
  readonly frame: HeaderFrame;
  readonly parts: Uint8Array[];
  /** Whether they still have to be read, but reach nobody. */
  readonly isIgnored: boolean;
}

export class HeaderFrames {
  readonly #connection: Connection;
  readonly #verdicts: Verdicts;
  readonly #reader: HeaderReader;
  /** How many streams the other end may promise. */
  readonly #mostPromised: number;
  #block: HeaderBlock | undefined;

  constructor(connection: Connection, verdicts: Verdicts, reader: HeaderReader, mostPromised: number) {
    this.#connection = connection;
    this.#verdicts = verdicts;
    this.#reader = reader;
    this.#mostPromised = mostPromised;
  }

  /** The stream whose continuation has to come next, if any. */
  get openStream(): number | undefined {
    return this.#block?.frame.streamId;
  }

  begin(frame: Frame, payload: Uint8Array) {
    const connection = this.#connection;
    const { type, flags, streamId } = frame;
    let at = 0;
    let end = payload.length;
    if ((flags & FLAG.PADDED) !== 0) {
      if (end === 0)
        return connection.terminate(CODE.PROTOCOL_ERROR, `${FRAME_NAMES[type]}: insufficient padding space`);
      at = 1;
      end -= payload[0]!;
    }
    const isPromise = type === FRAME.PUSH_PROMISE;
    const fixed = isPromise ? 4 : (flags & FLAG.PRIORITY) !== 0 ? PRIORITY_SIZE : 0;
    if (at + fixed > end) return connection.terminate(CODE.PROTOCOL_ERROR, `${FRAME_NAMES[type]}: invalid padding`);
    const promisedId = isPromise ? uint32At(payload, at) & LAST_STREAM : 0;
    const dependsOn = fixed === PRIORITY_SIZE ? uint32At(payload, at) & LAST_STREAM : 0;
    const kind = isPromise ? HEADERS_OF.REQUEST : this.#kindOf(streamId);
    const block = { ...frame, kind, promisedId };
    const isAccepted = isPromise ? this.#acceptPromise(block) : this.#acceptHeaders(block, dependsOn);
    if (connection.isEnding) return;
    if (!isAccepted) connection.glitch();
    this.#block = { frame: block, parts: [payload.subarray(at + fixed, end)], isIgnored: !isAccepted };
    if ((flags & FLAG.END_HEADERS) !== 0) this.#end();
  }

  /** Whether one more may come. */
  mayContinue(): boolean {
    return this.#block!.parts.length <= MOST_CONTINUATIONS;
  }

  continue(frame: Frame, payload: Uint8Array): void {
    this.#block!.parts.push(payload);
    if ((frame.flags & FLAG.END_HEADERS) !== 0) this.#end();
  }

  #kindOf(streamId: number): number {
    const connection = this.#connection;
    const stream = connection.streams.get(streamId);
    if (stream === undefined) return HEADERS_OF.REQUEST;
    if (stream.phase === RESERVED) return HEADERS_OF.PUSH_RESPONSE;
    if (stream.phase === OPENING && connection.isOwn(streamId)) return HEADERS_OF.RESPONSE;
    return HEADERS_OF.REST;
  }

  /** The connection ends over these headers, so that nobody wants them. */
  #refuse(error: number, reason: string): false {
    this.#verdicts.refuseFrame(error, reason);
    return false;
  }

  /** Whether the headers of a stream are wanted; where the connection ends over them that is asked for too. */
  #acceptHeaders({ streamId, kind }: HeaderFrame, dependsOn: number): boolean {
    if (streamId === 0) return this.#refuse(ERROR.PROTO, "HEADERS: stream_id == 0");
    if (kind === HEADERS_OF.REQUEST) return this.#acceptRequest(streamId, dependsOn);
    const stream = this.#connection.streams.get(streamId)!;
    return kind === HEADERS_OF.PUSH_RESPONSE ? this.#acceptPushResponse(stream) : this.#acceptFurther(stream, kind);
  }

  #acceptRequest(streamId: number, dependsOn: number): boolean {
    const connection = this.#connection;
    if (!connection.isServer)
      return connection.isIdle(streamId) && this.#refuse(ERROR.PROTO, "request HEADERS: client received request");
    if (connection.isOwn(streamId)) return this.#refuse(ERROR.PROTO, "request HEADERS: invalid stream_id");
    if (!connection.isNewFromPeer(streamId)) return false;
    connection.lastReceivedId = streamId;
    if (!this.#hasPlace("request")) return false;
    if (dependsOn === streamId) return this.#refuse(ERROR.PROTO, "request HEADERS: depend on itself");
    if (!this.#hasAskedPlace(streamId)) return false;
    connection.open(streamId, OPENING);
    connection.lastProcessedId = streamId;
    return this.#tellBegin(streamId, HEADERS_OF.REQUEST);
  }

  #acceptPushResponse(stream: Stream): boolean {
    const connection = this.#connection;
    if (connection.isServer)
      return this.#refuse(ERROR.PROTO, "HEADERS: no HEADERS allowed from client in reserved state");
    if (!this.#hasPlace("push response") || !this.#hasAskedPlace(stream.id)) return false;
    stream.phase = OPENED;
    stream.isPromised = false;
    connection.promisedCount--;
    connection.peerCount++;
    return this.#tellBegin(stream.id, HEADERS_OF.PUSH_RESPONSE);
  }

  /** The answer to a request, or what comes after the first headers of a stream. */
  #acceptFurther(stream: Stream, kind: number): boolean {
    if (stream.isReadEnded) return this.#refuse(ERROR.STREAM_CLOSED, "HEADERS: stream closed");
    if (kind === HEADERS_OF.RESPONSE) stream.phase = OPENED;
    else if (stream.rules.method === "CONNECT" && (this.#connection.isServer || isSuccess(stream.rules.status))) {
      this.#verdicts.refuseStream(stream.id, ERROR.PROTO);
      return false;
    }
    return stream.phase !== CLOSING && this.#tellBegin(stream.id, kind);
  }

  /** Whether another stream of the other end is allowed. */
  #hasPlace(what: string): boolean {
    const connection = this.#connection;
    if (connection.local[SETTING.MAX_CONCURRENT_STREAMS]! <= connection.peerCount)
      return this.#refuse(ERROR.PROTO, `${what} HEADERS: max concurrent streams exceeded`);
    return !connection.isEnding && !connection.hasSentGoaway;
  }

  /** The same by a limit that the other end may not know yet. */
  #hasAskedPlace(streamId: number): boolean {
    const connection = this.#connection;
    if (connection.asked[SETTING.MAX_CONCURRENT_STREAMS]! > connection.peerCount) return true;
    this.#verdicts.refuseStream(streamId, ERROR.REFUSED_STREAM);
    return false;
  }

  /** The owner sees headers begin for `streamId`; if it wants none, the stream they came on ends. */
  #tellBegin(streamId: number, kind: number, carrierId = streamId): boolean {
    const answer = this.#connection.reader.beginHeaders(streamId, kind);
    if (answer === null) throw new Failure(ERROR.CALLBACK_FAILURE);
    if (answer) return true;
    this.#connection.reset(carrierId, CODE.INTERNAL_ERROR);
    return false;
  }

  #acceptPromise({ streamId, promisedId }: HeaderFrame): boolean {
    const connection = this.#connection;
    if (streamId === 0) return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: stream_id == 0");
    if (connection.isServer || connection.local[SETTING.ENABLE_PUSH] === 0)
      return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: push disabled");
    if (!connection.isOwn(streamId)) return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: invalid stream_id");
    if (connection.isEnding || connection.hasSentGoaway) return false;
    if (!connection.isNewFromPeer(promisedId))
      return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: invalid promised_stream_id");
    if (connection.isIdle(streamId)) return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: stream in idle");
    connection.lastReceivedId = promisedId;
    const stream = connection.streams.get(streamId);
    const isUnwanted = connection.asked[SETTING.ENABLE_PUSH] === 0;
    const isTooMany = connection.promisedCount >= this.#mostPromised;
    if (stream === undefined || stream.phase === CLOSING || isUnwanted || isTooMany) {
      connection.reset(promisedId, CODE.CANCEL);
      return false;
    }
    if (stream.isReadEnded) return this.#refuse(ERROR.STREAM_CLOSED, "PUSH_PROMISE: stream closed");
    if (stream.rules.method === "CONNECT" && isSuccess(stream.rules.status))
      return this.#refuse(ERROR.PROTO, "PUSH_PROMISE: not allowed in CONNECT stream");
    connection.open(promisedId, RESERVED);
    connection.lastProcessedId = promisedId;
    return this.#tellBegin(promisedId, HEADERS_OF.REQUEST, streamId);
  }

  #end() {
    const { frame, parts, isIgnored } = this.#block!;
    this.#block = undefined;
    const connection = this.#connection;
    const subject = frame.promisedId || frame.streamId;
    const bytes = new ByteQueue();
    for (const part of parts) bytes.add(part);
    let isWanted = !isIgnored;
    try {
      this.#reader.read(bytes.take(bytes.size), (name, value, isSensitive) => {
        if (isWanted) isWanted = this.#takeHeader(frame, subject, name, value, isSensitive);
        return isWanted;
      });
    } catch (error) {
      if (!(error instanceof HeaderError)) throw error;
      if (isWanted) connection.reset(subject, CODE.COMPRESSION_ERROR);
      return connection.terminate(CODE.COMPRESSION_ERROR);
    }
    if (isWanted && !connection.isEnding) this.#finish(frame, subject);
  }

  #takeHeader(
    { kind, promisedId }: HeaderFrame,
    subject: number,
    name: string,
    value: string,
    isSensitive: boolean,
  ): boolean {
    const connection = this.#connection;
    const rules = connection.streams.get(subject)?.rules;
    if (rules !== undefined) {
      const isRequest = connection.isServer || promisedId !== 0;
      const isTrailer = kind === HEADERS_OF.REST && (connection.isServer || !rules.expectsFinal);
      const allowsProtocol = connection.isServer && connection.asked[SETTING.ENABLE_CONNECT_PROTOCOL] === 1;
      const verdict = rules.header(name, value, isRequest, isTrailer, allowsProtocol);
      if (verdict === BROKEN) {
        this.#verdicts.refuseStream(subject, ERROR.HTTP_HEADER);
        connection.glitch();
        return false;
      }
      if (verdict !== TAKEN) return true;
    }
    if (connection.reader.header(subject, name, value, isSensitive)) return true;
    connection.reset(subject, CODE.INTERNAL_ERROR);
    return false;
  }

  #finish(frame: HeaderFrame, subject: number) {
    const connection = this.#connection;
    const stream = connection.streams.get(frame.streamId);
    if (stream === undefined || stream.phase === CLOSING) return;
    const endsStream = frame.type === FRAME.HEADERS && (frame.flags & FLAG.END_STREAM) !== 0;
    const { rules } = connection.streams.get(subject) ?? stream;
    if (!isWhole(frame, rules, endsStream)) {
      this.#verdicts.refuseStream(subject, ERROR.HTTP_MESSAGING);
      connection.glitch();
      if (endsStream) stream.isReadEnded = true;
      return;
    }
    this.#verdicts.tell(frame, { promisedId: frame.promisedId });
    if (endsStream) connection.endReading(stream);
  }
}

const isSuccess = (status: number): boolean => Math.trunc(status / 100) === 2;

/** Whether these headers make sense, and with them the message if it ends here. */
function isWhole({ kind, promisedId }: HeaderFrame, rules: Stream["rules"], endsStream: boolean): boolean {
  if (promisedId !== 0) return rules.endRequest(true);
  const isRight =
    kind === HEADERS_OF.REQUEST
      ? rules.endRequest(false)
      : kind !== HEADERS_OF.REST || rules.expectsFinal
        ? rules.endAnswer()
        : endsStream;
  return isRight && (!endsStream || rules.end());
}
