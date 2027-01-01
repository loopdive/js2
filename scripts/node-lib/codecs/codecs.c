// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Node's four non-deflate streams, using the C sources in the same Node checkout.
// The caller sees stream numbers and words, never pointers into the codec heap.
#include <brotli/decode.h>
#include <brotli/encode.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <zstd.h>
#include <zstd_errors.h>

enum Mode { BR_READ = 8, BR_WRITE, ZS_WRITE, ZS_READ }; // Node's zlib constants.
enum Status { FAILED = -101, SHORT_INPUT = -102, TRAILING = -103, INCOMPLETE = -104 };

typedef struct Stream {
  struct Stream *next;
  unsigned id;
  enum Mode mode;
  void *state;
  uint8_t *dictionary;
  BrotliEncoderPreparedDictionary *prepared;
  uint64_t pledge, consumed;
  int emitted, complete, strict, ignore;
  unsigned prefix, possible;
} Stream;

static Stream *streams, *current;
static unsigned serial;
static const char *description;

// Every exchange is synchronous. The next stream may reuse both byte buffers.
typedef struct {
  uint8_t *data;
  size_t size, capacity;
} Buffer;
static Buffer input, output;
static size_t read_count, written;

static int reserve(Buffer *buffer, size_t size) {
  if (size > INT32_MAX)
    return FAILED;
  if (!buffer->data || size > buffer->capacity) {
    uint8_t *data = realloc(buffer->data, size + 4);
    if (!data)
      return FAILED;
    buffer->data = data;
    buffer->capacity = size;
  }
  buffer->size = size;
  return 0;
}

static unsigned create(enum Mode mode) {
  Stream *s = calloc(1, sizeof(Stream));
  if (!s)
    return 0;
  switch (mode) {
  case BR_READ:
    s->state = BrotliDecoderCreateInstance(NULL, NULL, NULL);
    break;
  case BR_WRITE:
    s->state = BrotliEncoderCreateInstance(NULL, NULL, NULL);
    break;
  case ZS_READ:
    s->state = ZSTD_createDCtx();
    break;
  case ZS_WRITE:
    s->state = ZSTD_createCCtx();
    break;
  }
  if (!s->state) {
    free(s);
    return 0;
  }
  s->next = streams;
  streams = current = s;
  s->mode = mode;
  s->pledge = ZSTD_CONTENTSIZE_UNKNOWN;
  return s->id = ++serial;
}

static void release(Stream *s) {
  Stream **link = &streams;
  while (*link != s)
    link = &(*link)->next;
  *link = s->next;
  switch (s->mode) {
  case BR_READ:
    BrotliDecoderDestroyInstance(s->state);
    break;
  case BR_WRITE:
    BrotliEncoderDestroyInstance(s->state);
    BrotliEncoderDestroyPreparedDictionary(s->prepared);
    break;
  case ZS_READ:
    ZSTD_freeDCtx(s->state);
    break;
  case ZS_WRITE:
    ZSTD_freeCCtx(s->state);
    break;
  }
  free(s->dictionary);
  free(s);
  current = NULL;
  if (!streams) {
    free(input.data);
    free(output.data);
    input = output = (Buffer){0};
  }
}

static int parameter(Stream *s, unsigned key, uint32_t value) {
  switch (s->mode) {
  case BR_READ:
    return BrotliDecoderSetParameter(s->state, key, value);
  case BR_WRITE:
    return BrotliEncoderSetParameter(s->state, key, value);
  case ZS_READ:
    return !ZSTD_isError(ZSTD_DCtx_setParameter(s->state, key, (int)value));
  case ZS_WRITE:
    return !ZSTD_isError(ZSTD_CCtx_setParameter(s->state, key, (int)value));
  }
  return 0;
}

static int dictionary(Stream *s) {
  if (!input.size)
    return 1;
  if (s->mode == ZS_READ)
    return !ZSTD_isError(ZSTD_DCtx_loadDictionary(s->state, input.data, input.size));
  if (s->mode == ZS_WRITE)
    return !ZSTD_isError(ZSTD_CCtx_loadDictionary(s->state, input.data, input.size));
  // Unlike Zstandard, Brotli borrows the raw bytes until the stream is closed.
  if (s->dictionary)
    return 0;
  s->dictionary = malloc(input.size);
  if (!s->dictionary)
    return 0;
  memcpy(s->dictionary, input.data, input.size);
  if (s->mode == BR_READ)
    return BrotliDecoderAttachDictionary(s->state, BROTLI_SHARED_DICTIONARY_RAW, input.size, s->dictionary);
  s->prepared = BrotliEncoderPrepareDictionary(BROTLI_SHARED_DICTIONARY_RAW, input.size, s->dictionary,
                                               BROTLI_MAX_QUALITY, NULL, NULL, NULL);
  return s->prepared && BrotliEncoderAttachPreparedDictionary(s->state, s->prepared);
}

static int brotli(Stream *s, unsigned flush) {
  const uint8_t *src = input.data;
  uint8_t *dst = output.data;
  size_t left = input.size, room = output.size;
  if (s->mode == BR_WRITE) {
    if (!BrotliEncoderCompressStream(s->state, flush, &left, &src, &room, &dst, NULL))
      return FAILED;
  } else {
    BrotliDecoderResult result = BrotliDecoderDecompressStream(s->state, &left, &src, &room, &dst, NULL);
    if (result == BROTLI_DECODER_RESULT_ERROR) {
      int error = BrotliDecoderGetErrorCode(s->state);
      description = BrotliDecoderErrorString(error);
      return error;
    }
    if (flush == BROTLI_OPERATION_FINISH && result == BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT)
      return SHORT_INPUT;
  }
  read_count = input.size - left;
  written = output.size - room;
  return 0;
}

// A later frame can start in one write and finish its magic number in another.
static int next_frame(Stream *s, const ZSTD_inBuffer *in) {
  static const uint8_t normal[] = {0x28, 0xb5, 0x2f, 0xfd};
  static const uint8_t skip[] = {0x50, 0x2a, 0x4d, 0x18};
  for (size_t at = in->pos; s->prefix < 4 && at < in->size; ++at) {
    unsigned i = s->prefix++;
    uint8_t byte = input.data[at];
    if (byte != normal[i])
      s->possible &= ~1u;
    if ((i ? byte : byte & 0xf0) != skip[i])
      s->possible &= ~2u;
  }
  return s->possible != 0;
}

static int zstd_error(ZSTD_ErrorCode code) {
  description = ZSTD_getErrorString(code);
  return code;
}

static int decompress(Stream *s, unsigned flush, ZSTD_inBuffer *in, ZSTD_outBuffer *out) {
  if (s->ignore || (s->complete && !in->size))
    return 0;
  do {
    if (s->complete) {
      s->possible = 3;
      s->prefix = 0;
    }
    if (s->possible && !next_frame(s, in)) {
      s->ignore = 1;
      return s->strict ? TRAILING : 0;
    }
    size_t result = ZSTD_decompressStream(s->state, out, in);
    if (ZSTD_isError(result))
      return zstd_error(ZSTD_getErrorCode(result));
    s->complete = result == 0;
  } while (s->complete && in->pos < in->size && out->pos < out->size);
  if (flush == ZSTD_e_end && !s->complete && in->pos == in->size && out->pos < out->size) {
    if (s->possible && s->prefix < 4)
      return s->strict ? TRAILING : 0;
    return SHORT_INPUT;
  }
  return 0;
}

static int compress(Stream *s, unsigned flush, ZSTD_inBuffer *in, ZSTD_outBuffer *out) {
  size_t result = ZSTD_compressStream2(s->state, out, in, flush);
  s->consumed += in->pos;
  s->emitted |= out->pos != 0;
  if (ZSTD_isError(result))
    return zstd_error(ZSTD_getErrorCode(result));
  if (!result && flush == ZSTD_e_end) {
    s->emitted = 0;
    // A single call with e_end overrides the pledge in libzstd. Node checks it anyway.
    if (s->pledge != ZSTD_CONTENTSIZE_UNKNOWN && s->consumed != s->pledge)
      return zstd_error(ZSTD_error_srcSize_wrong);
    s->pledge = ZSTD_CONTENTSIZE_UNKNOWN;
  }
  return 0;
}

static int run(Stream *s, unsigned flush) {
  if (!input.data || !output.size)
    return FAILED;
  if (s->mode == BR_READ || s->mode == BR_WRITE)
    return flush <= BROTLI_OPERATION_EMIT_METADATA ? brotli(s, flush) : FAILED;
  if (flush > ZSTD_e_end)
    return FAILED;
  ZSTD_inBuffer in = {input.data, input.size, 0};
  ZSTD_outBuffer out = {output.data, output.size, 0};
  int result = s->mode == ZS_WRITE ? compress(s, flush, &in, &out) : decompress(s, flush, &in, &out);
  read_count = in.pos;
  written = out.pos;
  return result;
}

// The same two-number calling convention as the compiler's other embedded engines.
// Each transaction selects one live stream before touching the shared scratch space.
__attribute__((export_name("js2_codec"))) double codec(double op, double value) {
  if (op == 0)
    return create((int)value);
  if (op == 1) {
    current = streams;
    while (current && current->id != value)
      current = current->next;
    return current != NULL;
  }
  if (!current)
    return FAILED;
  Stream *s = current;
  switch ((int)op) {
  case 2:
    release(s);
    return 0;
  case 3:
    return reserve(&input, (size_t)value);
  case 4:
    return reserve(&output, (size_t)value);
  case 5:
    return dictionary(s);
  case 6:
    if (s->mode != ZS_WRITE)
      return 0;
    s->pledge = (uint64_t)value;
    return !ZSTD_isError(ZSTD_CCtx_setPledgedSrcSize(s->state, s->pledge));
  case 7:
    s->strict = value != 0;
    return 0;
  case 8:
    read_count = written = 0;
    description = NULL;
    return run(s, (unsigned)value);
  case 9:
    return read_count;
  case 10:
    return written;
  case 11:
    return description && value >= 0 && value < strlen(description) ? description[(size_t)value] : 0;
  case 12:
    return s->emitted ? INCOMPLETE : 0;
  case 13: {
    size_t at = (size_t)value;
    uint32_t word = 0;
    if (at >= written)
      return FAILED;
    memcpy(&word, output.data + at, written - at < 4 ? written - at : 4);
    return word;
  }
  }
  if (op >= 32)
    return parameter(s, (unsigned)op - 32, (uint32_t)value);
  if (op < 0) {
    size_t at = (size_t)(-op - 1);
    if (at >= input.size)
      return FAILED;
    uint32_t word = (uint32_t)value;
    memcpy(input.data + at, &word, 4);
    return 0;
  }
  return FAILED;
}
