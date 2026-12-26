// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the library asks of `_kernels`, in the C that `src/frontend/c` translates. Every element of a tensor has four
 * bytes. The random numbers are PyTorch's for the same seed.
 */
export const KERNELS = String.raw`
#include <stdint.h>
#include <string.h>
#include <math.h>

/* The memory of the tensors: what is allocated last is given back first. */
#define PAGE 65536ul
static char *next;
static char *end;

static void reserve(size_t size) {
  if (size > (size_t)(end - next)) {
    size_t pages = (size - (end - next) + PAGE - 1) / PAGE;
    size_t first = __builtin_memory_grow(pages);
    if (first == SIZE_MAX) *(int *)(SIZE_MAX - 3) = 0; /* No memory has that address. */
    if (end == NULL) next = (char *)(first * PAGE);
    end = (char *)((first + pages) * PAGE);
  }
}
void *kernel_allocate(int count) {
  reserve((size_t)count * 4);
  char *made = next;
  next += count * 4;
  return made;
}
void *kernel_mark(void) {
  reserve(0);
  return next;
}
void kernel_reset(void *to) { next = to; }
void kernel_move(void *to, const void *from, int count) { memmove(to, from, count * 4); }

float kernel_load(const float *from) { return *from; }
int kernel_load_int(const int *from) { return *from; }
void kernel_store(float *to, float value) { *to = value; }
void kernel_store_int(int *to, int value) { *to = value; }

/* A tensor of up to four dimensions: a to d are its sizes, ta to td the steps between its elements. */
#define SHAPE int a, int b, int c, int d
#define STEPS(x) int x##a, int x##b, int x##c, int x##d
#define EACH for (int i = 0; i < a; i++) for (int j = 0; j < b; j++) for (int k = 0; k < c; k++) for (int l = 0; l < d; l++)
#define AT(x) x[i * x##a + j * x##b + k * x##c + l * x##d]

void kernel_copy(int *to, const int *from, SHAPE, STEPS(to), STEPS(from)) { EACH AT(to) = AT(from); }
void kernel_fill(float *to, float value, SHAPE, STEPS(to)) { EACH AT(to) = value; }
void kernel_fill_int(int *to, int value, SHAPE, STEPS(to)) { EACH AT(to) = value; }
void kernel_fill_where(float *to, const int *mask, float value, SHAPE, STEPS(to), STEPS(mask)) {
  EACH if (AT(mask)) AT(to) = value;
}

void kernel_fill_int_where(int *to, const int *mask, int value, SHAPE, STEPS(to), STEPS(mask)) {
  EACH if (AT(mask)) AT(to) = value;
}

/* The operators, in the order of the numbers that tensors.ts gives them. */
#define COMBINE(result, operator) EACH *result++ = AT(one) operator AT(two)
#define COMBINATIONS(type)                    \
  switch (operator) {                         \
    case 0: COMBINE(to, +); break;            \
    case 1: COMBINE(to, -); break;            \
    case 2: COMBINE(to, *); break;            \
    case 3: COMBINE(to, /); break;            \
    case 4: COMBINE(truth, <); break;         \
    case 5: COMBINE(truth, <=); break;        \
    case 6: COMBINE(truth, >); break;         \
    case 7: COMBINE(truth, >=); break;        \
    case 8: COMBINE(truth, ==); break;        \
    case 9: COMBINE(truth, !=); break;        \
  }
static void combine_ints(int operator, int *to, const int *one, const int *two, SHAPE, STEPS(one), STEPS(two)) {
  int *truth = to;
  COMBINATIONS(int)
}
void kernel_combine(int operator, float *to, const float *one, const float *two, SHAPE, STEPS(one), STEPS(two)) {
  int *truth = (int *)to;
  if (operator >= 16) {
    combine_ints(operator - 16, truth, (const int *)one, (const int *)two, a, b, c, d, onea, oneb, onec, oned, twoa, twob, twoc, twod);
    return;
  }
  COMBINATIONS(float)
}

void kernel_count(int *to, int start, int count) {
  for (int i = 0; i < count; i++) to[i] = start + i;
}
void kernel_lower_triangle(float *at, int rows, int columns) {
  for (int row = 0; row < rows; row++)
    for (int column = row + 1; column < columns; column++) at[row * columns + column] = 0;
}

/*
 * The rows of b are the columns of the usual matrix product. Four sums at a time, because the processor can add to
 * others while it waits for the first.
 */
static void rows_by_rows(float *to, const float *a, const float *b, int rows, int inner, int columns) {
  for (int row = 0; row < rows; row++, a += inner, to += columns) {
    const float *right = b;
    int column = 0;
    for (; column + 4 <= columns; column += 4, right += 4 * inner) {
      const float *second = right + inner, *third = second + inner, *fourth = third + inner;
      float w = 0, x = 0, y = 0, z = 0;
      for (int i = 0; i < inner; i++) {
        float left = a[i];
        w += left * right[i];
        x += left * second[i];
        y += left * third[i];
        z += left * fourth[i];
      }
      to[column] = w;
      to[column + 1] = x;
      to[column + 2] = y;
      to[column + 3] = z;
    }
    for (; column < columns; column++, right += inner) {
      float sum = 0;
      for (int i = 0; i < inner; i++) sum += a[i] * right[i];
      to[column] = sum;
    }
  }
}
void kernel_matmul(float *to, const float *a, const float *b, int rows, int inner, int columns) {
  memset(to, 0, rows * columns * 4);
  for (int row = 0; row < rows; row++) {
    float *line = to + row * columns;
    for (int i = 0; i < inner; i++) {
      float factor = a[row * inner + i];
      const float *right = b + i * columns;
      for (int column = 0; column < columns; column++) line[column] += factor * right[column];
    }
  }
}
void kernel_matmul_batch(float *to, const float *a, const float *b, int count, int rows, int inner, int columns) {
  for (int i = 0; i < count; i++)
    kernel_matmul(to + i * rows * columns, a + i * rows * inner, b + i * inner * columns, rows, inner, columns);
}
void kernel_linear(float *to, const float *x, const float *weight, const float *bias, int rows, int inner, int columns) {
  rows_by_rows(to, x, weight, rows, inner, columns);
  if (bias)
    for (int row = 0; row < rows; row++)
      for (int column = 0; column < columns; column++) to[row * columns + column] += bias[column];
}
/* 0 for an index outside of the vocabulary. */
int kernel_embedding(float *to, const int *indices, const float *weight, int count, int vocabulary, int size) {
  for (int i = 0; i < count; i++) {
    if (indices[i] < 0 || indices[i] >= vocabulary) return 0;
    memcpy(to + i * size, weight + indices[i] * size, size * 4);
  }
  return 1;
}
void kernel_layer_norm(float *to, const float *x, const float *scale, const float *offset, int rows, int n, double epsilon) {
  for (int row = 0; row < rows; row++, to += n, x += n) {
    double sum = 0, squares = 0;
    for (int i = 0; i < n; i++) sum += x[i];
    double mean = sum / n;
    for (int i = 0; i < n; i++) squares += (x[i] - mean) * (x[i] - mean);
    double factor = 1 / sqrt(squares / n + epsilon);
    for (int i = 0; i < n; i++) {
      double value = (x[i] - mean) * factor;
      if (scale) value *= scale[i];
      to[i] = offset ? value + offset[i] : value;
    }
  }
}

static float largest(const float *x, int n) {
  float most = x[0];
  for (int i = 1; i < n; i++) if (x[i] > most) most = x[i];
  return most;
}
void kernel_softmax(float *to, const float *x, int rows, int n) {
  for (int row = 0; row < rows; row++, to += n, x += n) {
    float most = largest(x, n), sum = 0;
    for (int i = 0; i < n; i++) sum += to[i] = expf(x[i] - most);
    for (int i = 0; i < n; i++) to[i] /= sum;
  }
}
/* The mean of the rows whose target is not ignored; 0 for a target that is no class. */
int kernel_cross_entropy(float *to, const float *logits, const int *targets, int rows, int classes, int ignored) {
  double loss = 0;
  int count = 0;
  for (int row = 0; row < rows; row++, logits += classes) {
    if (targets[row] == ignored) continue;
    if (targets[row] < 0 || targets[row] >= classes) return 0;
    double most = largest(logits, classes), sum = 0;
    for (int i = 0; i < classes; i++) sum += exp(logits[i] - most);
    loss += log(sum) - (logits[targets[row]] - most);
    count++;
  }
  *to = loss / count;
  return 1;
}

/* A power series near zero, and the continued fraction of 1 - erf(x) for large numbers. */
static double error_function(double x) {
  double size = fabs(x), sum;
  if (size > 6) return x < 0 ? -1 : 1;
  if (size < 2.5) {
    double term = size;
    sum = size;
    for (int n = 1; term > sum * 1e-10; n++) sum += term *= 2 * size * size / (2 * n + 1);
    sum *= exp(-size * size) * 1.12837916709551257390;
  } else {
    double tail = size;
    for (int n = 24; n > 0; n--) tail = size + n * 0.5 / tail;
    sum = 1 - exp(-size * size) * 0.56418958354775628695 / tail;
  }
  return x < 0 ? -sum : sum;
}
void kernel_gelu(float *to, const float *x, int count) {
  for (int i = 0; i < count; i++) to[i] = 0.5 * x[i] * (1 + error_function(x[i] * 0.70710678118654752440));
}
void kernel_gelu_tanh(float *to, const float *x, int count) {
  for (int i = 0; i < count; i++) {
    double value = x[i];
    to[i] = 0.5 * value * (1 + tanh(0.79788456080286535588 * (value + 0.044715 * value * value * value)));
  }
}
void kernel_relu(float *to, const float *x, int count) {
  for (int i = 0; i < count; i++) to[i] = x[i] > 0 ? x[i] : 0;
}
void kernel_exponentials(float *at, int count) {
  for (int i = 0; i < count; i++) at[i] = expf(at[i]);
}

/* batch heads, each with rows queries on columns keys of size numbers and values of width numbers. */
void kernel_attention(float *to, const float *queries, const float *keys, const float *values, int batch, int rows,
                      int columns, int size, int width, int causal) {
  float scale = 1 / sqrtf(size);
  char *start = kernel_mark();
  float *weights = kernel_allocate(columns);
  for (int head = 0; head < batch; head++) {
    for (int row = 0; row < rows; row++) {
      int seen = causal && row + 1 < columns ? row + 1 : columns;
      rows_by_rows(weights, queries + row * size, keys, 1, size, seen);
      for (int i = 0; i < seen; i++) weights[i] *= scale;
      kernel_softmax(weights, weights, 1, seen);
      kernel_matmul(to + row * width, weights, values, 1, seen, width);
    }
    to += rows * width;
    queries += rows * size;
    keys += columns * size;
    values += columns * width;
  }
  kernel_reset(start);
}

/* The k largest of each row, the largest first. */
void kernel_topk(float *values, int *indices, const float *from, int rows, int n, int k) {
  for (int row = 0; row < rows; row++, values += k, indices += k, from += n)
    for (int i = 0; i < n; i++) {
      int place = i < k ? i : k;
      while (place > 0 && from[i] > values[place - 1]) {
        if (place < k) {
          values[place] = values[place - 1];
          indices[place] = indices[place - 1];
        }
        place--;
      }
      if (place < k) {
        values[place] = from[i];
        indices[place] = i;
      }
    }
}

/* The random numbers of PyTorch on a CPU: the Mersenne Twister of Matsumoto and Nishimura (mt19937). */
#define WORDS 624
static unsigned state[WORDS];
static int position = WORDS;
static int has_spare;
static double spare;

void kernel_manual_seed(double seed) {
  state[0] = (unsigned)(unsigned long long)(long long)seed;
  for (int i = 1; i < WORDS; i++) state[i] = 1812433253u * (state[i - 1] ^ (state[i - 1] >> 30)) + i;
  position = WORDS;
  has_spare = 0;
}
static unsigned random_bits(void) {
  if (position == WORDS) {
    for (int i = 0; i < WORDS; i++) {
      unsigned both = (state[i] & 0x80000000u) | (state[(i + 1) % WORDS] & 0x7fffffffu);
      state[i] = state[(i + 397) % WORDS] ^ (both >> 1) ^ (both & 1 ? 0x9908b0dfu : 0);
    }
    position = 0;
  }
  unsigned bits = state[position++];
  bits ^= bits >> 11;
  bits ^= (bits << 7) & 0x9d2c5680u;
  bits ^= (bits << 15) & 0xefc60000u;
  return bits ^ (bits >> 18);
}
static float random_float(void) { return (random_bits() & 0xffffff) * (1.0f / 16777216); }
static double random_double(void) {
  unsigned long long high = random_bits();
  return (((high << 32) | random_bits()) & 9007199254740991ull) * (1.0 / 9007199254740992.0);
}
void kernel_uniform(float *at, int count, float from, float to) {
  for (int i = 0; i < count; i++) at[i] = random_float() * (to - from) + from;
}
/* Sixteen uniform numbers become normal ones, two and two (Box and Muller). */
static void normal_block(float *at, float mean, float deviation) {
  for (int i = 0; i < 8; i++) {
    float radius = sqrtf(-2 * logf(1 - at[i])), angle = 2.0f * (float)M_PI * at[i + 8];
    at[i] = radius * cosf(angle) * deviation + mean;
    at[i + 8] = radius * sinf(angle) * deviation + mean;
  }
}
static double random_normal(void) {
  if (has_spare) {
    has_spare = 0;
    return spare;
  }
  double angle = 2 * M_PI * random_double(), radius = sqrt(-2 * log1p(-random_double()));
  spare = radius * sin(angle);
  has_spare = 1;
  return radius * cos(angle);
}
void kernel_normal(float *at, int count, double mean, double deviation) {
  if (count < 16) {
    for (int i = 0; i < count; i++) at[i] = random_normal() * deviation + mean;
    return;
  }
  kernel_uniform(at, count, 0, 1);
  for (int i = 0; i + 16 <= count; i += 16) normal_block(at + i, mean, deviation);
  if (count % 16) {
    kernel_uniform(at + count - 16, 16, 0, 1);
    normal_block(at + count - 16, mean, deviation);
  }
}
/*
 * One sample of each row: the largest quotient of a weight and an exponential number. 1 for a weight that is none, 2 for
 * a row without weights.
 */
int kernel_multinomial(int *to, const float *weights, int rows, int n) {
  for (int row = 0; row < rows; row++) {
    float sum = 0;
    for (int i = 0; i < n; i++) {
      float weight = weights[row * n + i];
      if (!(weight >= 0 && weight <= 3.4028234663852886e38f)) return 1;
      sum += weight;
    }
    if (sum <= 0) return 2;
  }
  for (int row = 0; row < rows; row++, weights += n) {
    float most = -1;
    for (int i = 0; i < n; i++) {
      float quotient = weights[i] / (float)-log1p(-random_double());
      if (quotient > most) {
        most = quotient;
        to[row] = i;
      }
    }
  }
  return 0;
}
`;
