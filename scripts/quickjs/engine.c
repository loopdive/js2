// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) QuickJS as js2 links it into a program: one function that the program calls with two numbers, and one of the
// program that the engine calls. What the numbers of a message mean only the JavaScript on both sides knows
// (src/stdlib/run-time-code). Whoever sends a message writes all of it before the other side runs, and that side reads
// all of it before it writes, so one buffer serves both directions and calls inside each other.
#include <stdint.h>
#include <stdlib.h>
#include <sys/time.h>
#include <time.h>

#include "quickjs.h"

// The numbers of `ENGINE` in src/shared/contracts/engine-abi.ts.
enum { BEGIN, PUT, TAKE, RUN };
// The request of the engine for the time, `NOW` in src/stdlib/run-time-code/wire.ts.
enum { REQUEST_NOW = 0 };
// The stack of C has 576 KB, of which the first 64 are the program's (build.sh). WebAssembly's own runs out later than that: Node's has about 1 MB.
enum { STACK_SIZE = 384 * 1024 };

__attribute__((import_module("js2"), import_name("serve"))) void js2_serve(void);

static double *numbers;
static size_t capacity, end, at;

static void put(double number) {
  if (end == capacity) {
    capacity = capacity ? capacity * 2 : 256;
    numbers = realloc(numbers, capacity * sizeof *numbers);
    if (!numbers) abort();
  }
  numbers[end++] = number;
}

static double take(void) { return at < end ? numbers[at++] : 0; }

static void begin(void) { end = at = 0; }

static JSContext *context;
// The function that answers the messages of the program, once the engine has started.
static JSValue answer;
static int has_started;

static JSValue take_text(void) {
  size_t length = take();
  uint16_t *units = malloc(length * sizeof *units + 1);
  if (!units) abort();
  for (size_t i = 0; i < length; i++) units[i] = take();
  JSValue text = JS_NewStringUTF16(context, units, length);
  free(units);
  return text;
}

static JSValue js_begin(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  begin();
  return JS_UNDEFINED;
}

static JSValue js_put(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  double number;
  JS_ToFloat64(ctx, &number, argv[0]);
  put(number);
  return JS_UNDEFINED;
}

static JSValue js_take(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  return JS_NewNumber(ctx, take());
}

static JSValue js_put_text(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  size_t length;
  const uint16_t *units = JS_ToCStringLenUTF16(ctx, &length, argv[0]);
  if (!units) return JS_EXCEPTION;
  put(length);
  for (size_t i = 0; i < length; i++) put(units[i]);
  JS_FreeCStringUTF16(ctx, units);
  return JS_UNDEFINED;
}

static JSValue js_take_text(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) { return take_text(); }

static JSValue js_run(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  js2_serve();
  return JS_UNDEFINED;
}

// Whether a job waits; with `true` it runs all that wait. An error of a job is its promise's.
static JSValue js_jobs(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  JSRuntime *runtime = JS_GetRuntime(ctx);
  JSContext *of_job;
  if (JS_ToBool(ctx, argv[0]))
    while (JS_ExecutePendingJob(runtime, &of_job) != 0) continue;
  return JS_NewBool(ctx, JS_IsJobPending(runtime));
}

static JSValue js_set_global(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  JS_SetOuterGlobal(ctx, argv[0]);
  return JS_UNDEFINED;
}

static JSValue js_mark_scope(JSContext *ctx, JSValueConst this, int argc, JSValueConst *argv) {
  JS_MarkScope(argv[0]);
  return JS_UNDEFINED;
}

static const JSCFunctionListEntry functions[] = {
    JS_CFUNC_DEF("begin", 0, js_begin),          JS_CFUNC_DEF("put", 1, js_put),
    JS_CFUNC_DEF("take", 0, js_take),            JS_CFUNC_DEF("putText", 1, js_put_text),
    JS_CFUNC_DEF("takeText", 0, js_take_text),   JS_CFUNC_DEF("run", 0, js_run),
    JS_CFUNC_DEF("jobs", 1, js_jobs),            JS_CFUNC_DEF("setGlobal", 1, js_set_global),
    JS_CFUNC_DEF("markScope", 1, js_mark_scope),
};

// The first message is the text of a function: it gets `functions` and returns the one that answers.
static void start(void) {
  JSRuntime *runtime = JS_NewRuntime();
  JS_SetMaxStackSize(runtime, STACK_SIZE);
  // Without what a page has: that comes from the program, if it has it.
  context = JS_NewContextRaw(runtime);
  JS_AddIntrinsicBaseObjects(context);
  JS_AddIntrinsicDate(context);
  JS_AddIntrinsicEval(context);
  JS_AddIntrinsicRegExp(context);
  JS_AddIntrinsicJSON(context);
  JS_AddIntrinsicProxy(context);
  JS_AddIntrinsicMapSet(context);
  JS_AddIntrinsicTypedArrays(context);
  JS_AddIntrinsicPromise(context);
  JS_AddIntrinsicWeakRef(context);
  JSValue text = take_text();
  size_t length;
  const char *source = JS_ToCStringLen(context, &length, text);
  JSValue made = JS_Eval(context, source, length, "js2", JS_EVAL_TYPE_GLOBAL);
  JSValue engine = JS_NewObject(context);
  JS_SetPropertyFunctionList(context, engine, functions, sizeof functions / sizeof *functions);
  answer = JS_Call(context, made, JS_UNDEFINED, 1, &engine);
  JS_FreeCString(context, source);
  JS_FreeValue(context, text);
  JS_FreeValue(context, made);
  JS_FreeValue(context, engine);
  has_started = 1;
}

// 0, or 1 where the engine has no answer: it has no memory or no stack left.
static double run(void) {
  if (!context) {
    start();
    return JS_IsException(answer);
  }
  JSValue done = JS_Call(context, answer, JS_UNDEFINED, 0, NULL);
  int failed = JS_IsException(done);
  if (failed) JS_FreeValue(context, JS_GetException(context));
  JS_FreeValue(context, done);
  return failed;
}

__attribute__((export_name("js2_engine"))) double js2_engine(double operation, double value) {
  switch ((int)operation) {
    case BEGIN: begin(); return 0;
    case PUT: put(value); return 0;
    case TAKE: return take();
    default: return run();
  }
}

// The time is the program's.
int gettimeofday(struct timeval *restrict time, void *restrict zone) {
  // The engine asks while it starts, for the first state of a random generator that nothing uses (guest.ts).
  double now = 1;
  if (has_started) {
    begin();
    put(REQUEST_NOW);
    js2_serve();
    now = take();
  }
  int64_t whole = now;
  time->tv_sec = whole / 1000;
  time->tv_usec = whole % 1000 * 1000;
  return 0;
}
