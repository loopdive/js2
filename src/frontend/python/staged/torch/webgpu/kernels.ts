// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The kernels of `../kernels.ts` for tensors on the graphics processor, with the same names and parameters behind
 * `webgpu_`. Each only asks for its shader to run; the host runs them in this order. An address is that of a byte in
 * the one buffer with all tensors. Only a download waits for the graphics processor.
 */
import { SHAPES } from "../kernels.js";
import { SHADERS } from "./shaders.js";
import { TRAINING_REQUESTS } from "./training.js";

export const WEBGPU_KERNELS = String.raw`
#include <string.h>
#include <math.h>
${SHAPES}
/* What the host provides. The names and the shaders are texts in the memory of the program. */
void __webgpu_start(const char *shaders);
void __webgpu_reserve(const char *size);
void __webgpu_run(const char *shader, int groups, const int *arguments, int count);
void __webgpu_write(const void *to, const void *from, int size);
/* The answer is what the first element holds. */
int __webgpu_read(void *to, const void *from, int size);

static const char SHADERS[] = ${JSON.stringify(SHADERS)};

/*
 * Where the memory for the next tensor begins: at a multiple of 16 bytes, from where kernels can take four elements at
 * once. The first element says whether a shader met an index outside of its tensor.
 */
static unsigned webgpu_next = 16;
static int webgpu_started;

static void end_at(unsigned address) { webgpu_next = (address + 15) / 16 * 16; }
void *webgpu_mark(void) { return (void *)webgpu_next; }
void *webgpu_allocate(int count) {
  if (!webgpu_started) __webgpu_start(SHADERS);
  webgpu_started = 1;
  void *made = webgpu_mark();
  end_at(webgpu_next + count * 4);
  __webgpu_reserve((char *)webgpu_next);
  return made;
}
void webgpu_reset(void *to) { end_at((unsigned)to); }
void webgpu_upload(void *to, const void *from, int count) { __webgpu_write(to, from, count * 4); }
/* 0 if a shader met an index outside of its tensor. */
int webgpu_download(void *to, const void *from, int count) {
  return __webgpu_read(to, from, count * 4) == 0;
}

/* The shaders count elements instead of bytes. */
#define ELEMENT(address) (int)((unsigned)(address) / 4)
#define BITS(number) *(int *)&number
/* One invocation for each element, or one workgroup for each row. */
#define RUN(shader, groups, ...)                                          \
  {                                                                       \
    int arguments[] = {__VA_ARGS__};                                      \
    __webgpu_run(#shader, groups, arguments, sizeof arguments / 4);       \
  }
#define EACH_ELEMENT(shader, count, ...) RUN(shader, ((count) + 63) / 64, __VA_ARGS__)
#define SIZES a, b, c, d
#define ALL(x) x##a, x##b, x##c, x##d
#define SIZE (a * b * c * d)

void webgpu_copy(int *to, const int *from, SHAPE, STEPS(to), STEPS(from)) {
  EACH_ELEMENT(copy, SIZE, ELEMENT(to), ELEMENT(from), SIZE, 0, SIZES, ALL(to), ALL(from))
}
void webgpu_move(void *to, const void *from, int count) {
  char *start = webgpu_mark(), *between = webgpu_allocate(count);
  webgpu_copy((int *)between, from, 1, 1, 1, count, 0, 0, 0, 1, 0, 0, 0, 1);
  webgpu_copy(to, (int *)between, 1, 1, 1, count, 0, 0, 0, 1, 0, 0, 0, 1);
  webgpu_reset(start);
}
void webgpu_fill_int(int *to, int value, SHAPE, STEPS(to)) {
  EACH_ELEMENT(fill, SIZE, ELEMENT(to), value, SIZE, 0, SIZES, ALL(to))
}
void webgpu_fill(float *to, float value, SHAPE, STEPS(to)) {
  webgpu_fill_int((int *)to, BITS(value), SIZES, ALL(to));
}
void webgpu_fill_int_where(int *to, const int *mask, int value, SHAPE, STEPS(to), STEPS(mask)) {
  EACH_ELEMENT(fill_where, SIZE, ELEMENT(to), value, SIZE, ELEMENT(mask), SIZES, ALL(to), ALL(mask))
}
void webgpu_fill_where(float *to, const int *mask, float value, SHAPE, STEPS(to), STEPS(mask)) {
  webgpu_fill_int_where((int *)to, mask, BITS(value), SIZES, ALL(to), ALL(mask));
}
void webgpu_combine(int operator, float *to, const float *one, const float *two, SHAPE, STEPS(one), STEPS(two)) {
  EACH_ELEMENT(combine, SIZE, ELEMENT(to), ELEMENT(one), ELEMENT(two), SIZE, SIZES, ALL(one), ALL(two), operator)
}
void webgpu_count(int *to, int start, int count) {
  EACH_ELEMENT(count_up, count, ELEMENT(to), start, count)
}
void webgpu_lower_triangle(float *at, int rows, int columns) {
  EACH_ELEMENT(lower_triangle, rows * columns, ELEMENT(at), rows, columns)
}

/*
 * The rows of a, left_step apart, times b, whose elements lie column_step apart from column to column and inner_step
 * within one. Each of the count matrices has rows rows in a, and in b begins matrix_step behind the last.
 */
static void products(float *to, const float *a, const float *b, const float *bias, int count, int rows, int inner,
                     int columns, int left_step, int matrix_step, int column_step, int inner_step, float scale) {
#define PRODUCTS                                                                                  \
  ELEMENT(to), ELEMENT(a), ELEMENT(b), ELEMENT(bias), count, rows, inner, columns, left_step,     \
      matrix_step, column_step, inner_step, BITS(scale)
  int in_fours = (ELEMENT(to) | ELEMENT(a) | ELEMENT(b) | ELEMENT(bias) | columns | left_step | matrix_step) % 4 == 0;
  int blocks = count * ((rows + 3) / 4) * (columns / 4);
  if (in_fours && inner_step == 1 && (inner | column_step) % 4 == 0)
    EACH_ELEMENT(products_with_rows, blocks, PRODUCTS)
  else if (in_fours && column_step == 1 && inner_step % 4 == 0)
    EACH_ELEMENT(products_with_columns, blocks, PRODUCTS)
  else
    EACH_ELEMENT(products, count * rows * columns, PRODUCTS)
}
void webgpu_matmul_batch(float *to, const float *a, const float *b, int count, int rows, int inner, int columns) {
  products(to, a, b, NULL, count, rows, inner, columns, inner, inner * columns, 1, columns, 1);
}
void webgpu_matmul(float *to, const float *a, const float *b, int rows, int inner, int columns) {
  webgpu_matmul_batch(to, a, b, 1, rows, inner, columns);
}
void webgpu_linear(float *to, const float *x, const float *weight, const float *bias, int rows, int inner, int columns) {
  products(to, x, weight, bias, 1, rows, inner, columns, inner, 0, inner, 1, 1);
}
/* The next download reports an index outside of the vocabulary. */
int webgpu_embedding(float *to, const int *indices, const float *weight, int count, int vocabulary, int size) {
  EACH_ELEMENT(embedding, count * size, ELEMENT(to), ELEMENT(indices), ELEMENT(weight), count, vocabulary, size)
  return 1;
}
void webgpu_layer_norm(float *to, const float *x, const float *scale, const float *offset, int rows, int n, double epsilon) {
  float small = epsilon;
  RUN(layer_norm, rows, ELEMENT(to), ELEMENT(x), ELEMENT(scale), ELEMENT(offset), rows, n, BITS(small))
}
/*
 * The rows lie step apart, with zeros behind the result of each. Of causal rows, each sees one element more than the one
 * before it; 0 if all see everything.
 */
static void softmax_of_seen(float *to, const float *x, int rows, int n, int step, int causal) {
  RUN(softmax, rows, ELEMENT(to), ELEMENT(x), causal, step, rows, n)
}
void webgpu_softmax(float *to, const float *x, int rows, int n) { softmax_of_seen(to, x, rows, n, n, 0); }

#define APPLY(name, kind)                                       \
  void webgpu_##name(float *to, const float *x, int count) {    \
    EACH_ELEMENT(apply, count, ELEMENT(to), ELEMENT(x), count, kind) \
  }
APPLY(gelu, 0)
APPLY(gelu_tanh, 1)
APPLY(relu, 2)
void webgpu_exponentials(float *at, int count) {
  EACH_ELEMENT(apply, count, ELEMENT(at), ELEMENT(at), count, 3)
}

void webgpu_attention(float *to, const float *queries, const float *keys, const float *values, int batch, int rows,
                      int columns, int size, int width, int causal) {
  /* Rows of weights that begin at a multiple of four. What the products find behind the last key is not used. */
  int step = (columns + 3) / 4 * 4;
  void *start = webgpu_mark();
  float *weights = webgpu_allocate(batch * rows * step);
  products(weights, queries, keys, NULL, batch, rows, size, step, size, columns * size, size, 1, 1 / sqrtf(size));
  softmax_of_seen(weights, weights, batch * rows, columns, step, causal ? rows : 0);
  products(to, weights, values, NULL, batch, rows, columns, width, step, columns * width, 1, width, 1);
  webgpu_reset(start);
}
${TRAINING_REQUESTS}`;
