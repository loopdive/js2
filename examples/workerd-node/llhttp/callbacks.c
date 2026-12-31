#include "llhttp.h"

// Input and events each fit in one WASI transfer. Span offsets refer to the current chunk.
static llhttp_t parser;
#ifdef JOINED
static const char *bytes;
#else
static char bytes[65536];
#endif
static int output[16384];
static int used;

static int emit(int kind, int a, int b) {
  if (used + 3 > 16384) return HPE_USER;
  output[used++] = kind;
  output[used++] = a;
  output[used++] = b;
  return 0;
}

#define SIMPLE(name, id) static int name(llhttp_t *p) { return emit(id, 0, 0); }
#define SPAN(name, id) static int name(llhttp_t *p, const char *at, size_t n) { \
  return emit(id, at - bytes, at - bytes + n); \
}
SIMPLE(begin, 1)
SPAN(url, 2)
SPAN(field, 3)
SPAN(value, 4)
SIMPLE(pair, 5)
static int headers(llhttp_t *p) {
  return emit(6, 256 * p->http_major + p->http_minor, p->method);
}
SPAN(body, 7)
SIMPLE(done, 8)

static const llhttp_settings_t callbacks = {
  .on_message_begin = begin,
  .on_url = url,
  .on_header_field = field,
  .on_header_value = value,
  .on_header_value_complete = pair,
  .on_headers_complete = headers,
  .on_body = body,
  .on_message_complete = done
};

#ifndef JOINED
char *buffer(void) { return bytes; }
#endif
int *events(void) { return output; }
void reset(void) { llhttp_init(&parser, HTTP_REQUEST, &callbacks); }
int finish(void) { return llhttp_finish(&parser); }

int parse(int length) {
  if (length < 0 || length > 65536) return -1;
  used = 0;
  int status = llhttp_execute(&parser, bytes, length);
  return status ? -status : used * 4;
}

#ifdef JOINED
// The command owns the input buffer. Events stay in this instance's C data.
int reactor(int op, const char *input, int length) {
  if (op == 0) {
    reset();
    return (int)events();
  }
  if (op == 2) return finish();
  if (op != 1) return -1;
  bytes = input;
  return parse(length);
}
#endif
