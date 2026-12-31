// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The numbers of RFC 9113 and of nghttp2, whose errors Node's own files know. */
export const FRAME = {
  DATA: 0,
  HEADERS: 1,
  PRIORITY: 2,
  RST_STREAM: 3,
  SETTINGS: 4,
  PUSH_PROMISE: 5,
  PING: 6,
  GOAWAY: 7,
  WINDOW_UPDATE: 8,
  CONTINUATION: 9,
  ALTSVC: 10,
  ORIGIN: 12,
};

export const FLAG = { END_STREAM: 1, ACK: 1, END_HEADERS: 4, PADDED: 8, PRIORITY: 32 };

/** What ends a stream or a connection, as the other end reads it. */
export const CODE = {
  NO_ERROR: 0,
  PROTOCOL_ERROR: 1,
  INTERNAL_ERROR: 2,
  FLOW_CONTROL_ERROR: 3,
  STREAM_CLOSED: 5,
  FRAME_SIZE_ERROR: 6,
  REFUSED_STREAM: 7,
  CANCEL: 8,
  COMPRESSION_ERROR: 9,
  ENHANCE_YOUR_CALM: 11,
};

/** What nghttp2 answers its caller. */
export const ERROR = {
  INVALID_ARGUMENT: -501,
  PROTO: -505,
  STREAM_ID_NOT_AVAILABLE: -509,
  STREAM_CLOSED: -510,
  STREAM_CLOSING: -511,
  STREAM_SHUT_WR: -512,
  INVALID_STREAM_STATE: -514,
  START_STREAM_NOT_ALLOWED: -516,
  FRAME_SIZE_ERROR: -522,
  FLOW_CONTROL: -524,
  PUSH_DISABLED: -528,
  DATA_EXIST: -529,
  SESSION_CLOSING: -530,
  HTTP_HEADER: -531,
  HTTP_MESSAGING: -532,
  REFUSED_STREAM: -533,
  CALLBACK_FAILURE: -902,
  BAD_CLIENT_MAGIC: -903,
  FLOODED: -904,
  TOO_MANY_CONTINUATIONS: -905,
};

/** The code that tells the other end of an error. */
export function codeOf(error: number): number {
  switch (error) {
    case ERROR.STREAM_CLOSED:
      return CODE.STREAM_CLOSED;
    case ERROR.FRAME_SIZE_ERROR:
      return CODE.FRAME_SIZE_ERROR;
    case ERROR.FLOW_CONTROL:
      return CODE.FLOW_CONTROL_ERROR;
    case ERROR.REFUSED_STREAM:
      return CODE.REFUSED_STREAM;
    case ERROR.PROTO:
    case ERROR.HTTP_HEADER:
    case ERROR.HTTP_MESSAGING:
      return CODE.PROTOCOL_ERROR;
    default:
      return CODE.INTERNAL_ERROR;
  }
}

/** Which headers a frame carries. */
export const HEADERS_OF = { REQUEST: 0, RESPONSE: 1, PUSH_RESPONSE: 2, REST: 3 };

export const SETTING = {
  HEADER_TABLE_SIZE: 1,
  ENABLE_PUSH: 2,
  MAX_CONCURRENT_STREAMS: 3,
  INITIAL_WINDOW_SIZE: 4,
  MAX_FRAME_SIZE: 5,
  MAX_HEADER_LIST_SIZE: 6,
  ENABLE_CONNECT_PROTOCOL: 8,
  NO_RFC7540_PRIORITIES: 9,
};

/** So many answers may wait for an end that asks and does not read. */
export const MOST_ANSWERS = 1000;
/** What a client says first. */
export const PREFACE = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

/** Those that messages name. */
export const FRAME_NAMES: Record<number, string> = {
  [FRAME.HEADERS]: "HEADERS",
  [FRAME.PUSH_PROMISE]: "PUSH_PROMISE",
  [FRAME.SETTINGS]: "SETTINGS",
  [FRAME.PING]: "PING",
  [FRAME.GOAWAY]: "GOAWAY",
};

export interface Frame {
  readonly type: number;
  readonly flags: number;
  readonly streamId: number;
  readonly length: number;
}

/** What the owner of the connection hears of a frame beside that; which of it depends on the type. */
export interface FrameDetails {
  readonly settings?: readonly (readonly [setting: number, value: number])[];
  /** Of PING and GOAWAY. */
  readonly data?: Uint8Array;
  readonly lastStreamId?: number;
  readonly code?: number;
  readonly dependsOn?: number;
  readonly isExclusive?: boolean;
  readonly weight?: number;
  /** Of ALTSVC. */
  readonly origin?: string;
  readonly value?: string;
  readonly origins?: readonly string[];
  /** The stream that PUSH_PROMISE begins. */
  readonly promisedId?: number;
}

export const FRAME_HEADER = 9;
/** What every end takes in one frame. */
export const USUAL_FRAME = 16384;
export const LARGEST_FRAME = 0xffffff;
export const SETTING_SIZE = 6;
/** The part of a frame that names a priority. */
export const PRIORITY_SIZE = 5;
export const LARGEST_WINDOW = 0x7fffffff;
export const LAST_STREAM = 0x7fffffff;

export function frameHeader(length: number, type: number, flags: number, streamId: number): Uint8Array {
  return new Uint8Array([
    length >>> 16,
    length >>> 8,
    length,
    type,
    flags,
    streamId >>> 24,
    streamId >>> 16,
    streamId >>> 8,
    streamId,
  ]);
}
