// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What `numpy.random` asks of `_kernels`. The distributions and the Mersenne Twister are NumPy's own
 * (`third_party/numpy/random.c`); here are the seeds, which NumPy has in Cython, PCG64, whose C returns structs, and a
 * loop for each distribution.
 */
import { EMBEDDER_RANDOM } from "@loopdive/js2-core/shared/contracts/host-random.js";

interface Distribution {
  /** How many parameters it has. */
  readonly count: number;
  /** The C that draws a number for `Generator`, and the one for `RandomState`. */
  readonly now: string;
  readonly before: string;
  readonly isWhole: boolean;
}

/** `name` or `name:count of parameters`. */
const rows = (names: string, isWhole: boolean, toRow: (name: string) => readonly [now: string, before: string]) =>
  names.split(" ").map((row): readonly [string, Distribution] => {
    const [name, count = "0"] = row.split(":");
    const [now, before] = toRow(name!);
    return [name!, { count: Number(count), now, before, isWhole }];
  });

const DISTRIBUTIONS = [
  ...rows("standard_normal", false, () => ["random_standard_normal(bits", "legacy_gauss(old"]),
  ...rows(
    "standard_exponential standard_gamma:1 standard_cauchy standard_t:1 normal:2 exponential:1 gamma:2 beta:2 f:2 " +
      "chisquare:1 noncentral_chisquare:2 noncentral_f:3 pareto:1 weibull:1 power:1 lognormal:2 wald:2",
    false,
    (name) => [`random_${name}(bits`, `legacy_${name}(old`],
  ),
  ...rows("vonmises:2 rayleigh:1", false, (name) => [`random_${name}(bits`, `legacy_${name}(bits`]),
  ...rows("uniform:2 laplace:2 gumbel:2 logistic:2 triangular:3", false, (name) => [
    `random_${name}(bits`,
    `random_${name}(bits`,
  ]),
  ...rows("poisson:1 geometric:1 zipf:1 hypergeometric:3", true, (name) => [
    `random_${name}(bits`,
    `legacy_random_${name}(bits`,
  ]),
  ...rows("logseries:1", true, () => ["random_logseries(bits", "legacy_logseries(bits"]),
  ...rows("negative_binomial:2", true, () => ["random_negative_binomial(bits", "legacy_negative_binomial(old"]),
  ...rows("binomial:2", true, () => ["drawn_binomial(bits", "drawn_legacy_binomial(bits"]),
];

/** A parameter is an array of doubles, or one number for all draws: then its step is 0. */
function loopOf(name: string, call: string, { count, isWhole }: Distribution): string {
  const places = ["a", "b", "c"].slice(0, count);
  const parameters = places.map((place) => `, const double *${place}, int ${place}_step`).join("");
  const next = places.map((place) => ` ${place} += ${place}_step;`).join("");
  return `void kernel_np_random_${name}(bitgen_t *bits, int n, ${isWhole ? "long long" : "double"} *made${parameters}) {
  aug_bitgen_t *old = &((Twister *)bits)->old;
  for (int i = 0; i < n; i++) { made[i] = ${[call, ...places.map((place) => `*${place}`)].join(", ")});${next} }
}`;
}

export const BEFORE_RANDOM = String.raw`
#include <stdint.h>
#include <math.h>
#include <string.h>
#define __builtin_isnan(x) ((x) != (x))

/* PCG64: two numbers of 128 bits. The Mersenne Twister has its state behind it. */
typedef struct {
  int is_twister, has_half;
  uint32_t half;
  uint64_t high, low, step_high, step_low;
} bitgen_t;
uint32_t next_uint32(bitgen_t *bits);
uint64_t next_uint64(bitgen_t *bits);
double next_double(bitgen_t *bits);
#define legacy_double(old) next_double((old)->bit_generator)
`;

export const RANDOM_KERNELS = String.raw`
long long llabs(long long value) { return value < 0 ? -value : value; }

typedef struct {
  bitgen_t bits;
  aug_bitgen_t old;
  mt19937_state twister;
} Twister;

/* state = state * 0x2360ed051fc65da44385df649fccf645 + step */
static void pcg_step(bitgen_t *bits) {
  const uint64_t factor_high = 0x2360ed051fc65da4ULL, factor_low = 0x4385df649fccf645ULL;
  const uint64_t high = bits->high, low = bits->low;
  const uint64_t a = low >> 32, b = low & 0xffffffffULL, c = factor_low >> 32, d = factor_low & 0xffffffffULL;
  const uint64_t first = b * d, second = a * d + (first >> 32), third = b * c + (second & 0xffffffffULL);
  const uint64_t made = low * factor_low, sum = made + bits->step_low;
  bits->high = a * c + (second >> 32) + (third >> 32) + high * factor_low + low * factor_high + bits->step_high + (sum < made);
  bits->low = sum;
}

uint64_t next_uint64(bitgen_t *bits) {
  if (bits->is_twister) {
    mt19937_state *twister = &((Twister *)bits)->twister;
    const uint64_t high = mt19937_next32(twister);
    return high << 32 | mt19937_next32(twister);
  }
  pcg_step(bits);
  const uint64_t mixed = bits->high ^ bits->low;
  const int turn = bits->high >> 58;
  return mixed >> turn | mixed << (-turn & 63);
}
uint32_t next_uint32(bitgen_t *bits) {
  if (bits->is_twister) return mt19937_next32(&((Twister *)bits)->twister);
  if (bits->has_half) {
    bits->has_half = 0;
    return bits->half;
  }
  const uint64_t next = next_uint64(bits);
  bits->has_half = 1;
  bits->half = next >> 32;
  return next;
}
double next_double(bitgen_t *bits) {
  if (bits->is_twister) return mt19937_next_double(&((Twister *)bits)->twister);
  return (next_uint64(bits) >> 11) * (1.0 / 9007199254740992.0);
}

/* The words of a seed, and SeedSequence: they are mixed into a pool of four, out of which the state comes. */
static int add_words(uint32_t *words, int count, uint64_t value) {
  do words[count++] = value;
  while (value >>= 32);
  return count;
}
int kernel_np_random_add(uint32_t *words, int count, double value) { return add_words(words, count, (uint64_t)value); }
int kernel_np_random_add_all(uint32_t *words, int count, const long long *values, int size) {
  for (int i = 0; i < size; i++) count = add_words(words, count, values[i]);
  return count;
}
/* In front of the key of a sequence that another one has made. */
int kernel_np_random_padded(uint32_t *words, int count) {
  while (count < 4) words[count++] = 0;
  return count;
}
double __embedder_${EMBEDDER_RANDOM.name}(void);
void kernel_np_random_entropy(uint32_t *words) {
  for (int i = 0; i < 4; i++) words[i] = (uint32_t)__embedder_${EMBEDDER_RANDOM.name}();
}

int kernel_np_random_state_size(void) { return sizeof(Twister) / 4; }

static uint32_t factor;
static uint32_t hashmix(uint32_t value) {
  value ^= factor;
  factor *= 0x931e8875u;
  value *= factor;
  return value ^ value >> 16;
}
static uint32_t mix(uint32_t x, uint32_t y) {
  const uint32_t mixed = 0xca01f9ddu * x - 0x4973f715u * y;
  return mixed ^ mixed >> 16;
}
static uint32_t pool[4];
static void fill_pool(const uint32_t *words, int count) {
  factor = 0x43b0d7e5u;
  for (int i = 0; i < 4; i++) pool[i] = hashmix(i < count ? words[i] : 0);
  for (int from = 0; from < 4; from++)
    for (int to = 0; to < 4; to++)
      if (from != to) pool[to] = mix(pool[to], hashmix(pool[from]));
  for (int from = 4; from < count; from++)
    for (int to = 0; to < 4; to++) pool[to] = mix(pool[to], hashmix(words[from]));
  factor = 0x8b51f9ddu;
}
static uint32_t state_word(int index) {
  uint32_t value = pool[index & 3] ^ factor;
  factor *= 0x58f38dedu;
  value *= factor;
  return value ^ value >> 16;
}
static uint64_t state_pair(int index) {
  const uint64_t low = state_word(index);
  return (uint64_t)state_word(index + 1) << 32 | low;
}

void kernel_np_random_pcg64(bitgen_t *bits, const uint32_t *words, int count) {
  fill_pool(words, count);
  const uint64_t high = state_pair(0), low = state_pair(2), step_high = state_pair(4), step_low = state_pair(6);
  bits->is_twister = bits->has_half = 0;
  bits->step_high = step_high << 1 | step_low >> 63;
  bits->step_low = step_low << 1 | 1;
  bits->high = bits->low = 0;
  pcg_step(bits);
  bits->low += low;
  bits->high += high + (bits->low < low);
  pcg_step(bits);
}

static mt19937_state *new_twister(bitgen_t *bits) {
  Twister *made = (Twister *)bits;
  made->bits.is_twister = 1;
  made->old.bit_generator = bits;
  made->old.has_gauss = 0;
  made->old.gauss = 0;
  return &made->twister;
}
void kernel_np_random_mt19937(bitgen_t *bits, const uint32_t *words, int count) {
  mt19937_state *twister = new_twister(bits);
  fill_pool(words, count);
  for (int i = 0; i < 624; i++) twister->key[i] = state_word(i);
  twister->key[0] = 0x80000000u;
  twister->pos = 623;
}
void kernel_np_random_seed(bitgen_t *bits, double seed) { mt19937_seed(new_twister(bits), (uint32_t)seed); }
void kernel_np_random_seeds(bitgen_t *bits, uint32_t *words, int count) {
  mt19937_init_by_array(new_twister(bits), words, count);
}
/* The generator of the functions of the module. */
static Twister shared;
void *kernel_np_random_shared(void) { return &shared; }
void *kernel_np_random_shared_by_chance(void) {
  if (!shared.bits.is_twister) {
    uint32_t words[4];
    kernel_np_random_entropy(words);
    kernel_np_random_mt19937(&shared.bits, words, 4);
  }
  return &shared;
}

/* Where a single number is written to, and where the kernels read parameters that are the same for all draws. */
static long long place;
static double given[3];
void *kernel_np_random_place(void) { return &place; }
void *kernel_np_random_give(int index, double value) {
  given[index] = value;
  return &given[index];
}

void kernel_np_random_random(bitgen_t *bits, int n, double *made) { random_standard_uniform_fill(bits, n, made); }
/* Whole numbers from \`low\` to \`high\`, both included. */
void kernel_np_random_integers(bitgen_t *bits, int n, long long *made, double low, double high, int is_masked) {
  random_bounded_uint64_fill(bits, (uint64_t)(long long)low, (uint64_t)((long long)high - (long long)low), n, is_masked, (uint64_t *)made);
}
void kernel_np_random_truths(bitgen_t *bits, int n, unsigned char *made, int low, int high, int is_masked) {
  random_bounded_bool_fill(bits, low, high - low, n, is_masked, made);
}
void kernel_np_random_integers_between(bitgen_t *bits, int n, long long *made, const long long *low, int low_step, const long long *high, int high_step, int is_masked) {
  for (int i = 0; i < n; i++) {
    const uint64_t range = (uint64_t)high[i * high_step] - (uint64_t)low[i * low_step];
    made[i] = random_bounded_uint64(bits, low[i * low_step], range, is_masked ? gen_mask(range) : 0, is_masked);
  }
}
/* The first \`first\` of \`n\` elements stay. */
void kernel_np_random_shuffle(bitgen_t *bits, int n, int first, char *data, int step, int size) {
  char kept[8];
  for (int i = n - 1; i >= first; i--) {
    const int j = random_interval(bits, i);
    memcpy(kept, data + j * step, size);
    memcpy(data + j * step, data + i * step, size);
    memcpy(data + i * step, kept, size);
  }
}
void kernel_np_random_shuffle_rows(bitgen_t *bits, int rows, int n, char *data, int size) {
  for (int i = 0; i < rows; i++) kernel_np_random_shuffle(bits, n, 0, data + i * n * size, size, size);
}
static void shuffle_numbers(bitgen_t *bits, int n, int first, long long *data) {
  for (int i = n - 1; i >= first; i--) {
    const int j = random_bounded_uint64(bits, 0, i, 0, 0);
    const long long kept = data[j];
    data[j] = data[i];
    data[i] = kept;
  }
}
/* \`size\` different ones of \`n\` numbers. For many of them all are shuffled, else they are found in Floyd's way. */
static int takes_all(int n, int size, int is_shuffled) { return n > 10000 && size > n / (is_shuffled ? 50 : 20); }
static int places_for(int size) { return gen_mask((uint64_t)(1.2 * size)) + 1; }
int kernel_np_random_space_for_few(int n, int size, int is_shuffled) {
  return 2 * (takes_all(n, size, is_shuffled) ? n : places_for(size));
}
void kernel_np_random_few(bitgen_t *bits, int n, int size, long long *made, long long *space, int is_shuffled) {
  if (takes_all(n, size, is_shuffled)) {
    for (int i = 0; i < n; i++) space[i] = i;
    shuffle_numbers(bits, n, size < n ? n - size : 1, space);
    memcpy(made, space + n - size, size * sizeof *made);
    return;
  }
  const int places = places_for(size), mask = places - 1;
  for (int i = 0; i < places; i++) space[i] = -1;
  for (int j = n - size; j < n; j++) {
    long long value = random_bounded_uint64(bits, 0, j, 0, 0);
    int place = value & mask;
    while (space[place] != -1 && space[place] != value) place = (place + 1) & mask;
    if (space[place] != -1) {
      value = j;
      place = j & mask;
      while (space[place] != -1) place = (place + 1) & mask;
    }
    space[place] = value;
    made[j - n + size] = value;
  }
  if (is_shuffled) shuffle_numbers(bits, size, 1, made);
}

/* As exactly as NumPy adds probabilities. */
double kernel_np_random_sum(const double *values, int n) {
  if (n <= 0) return 0;
  double sum = values[0], lost = 0;
  for (int i = 1; i < n; i++) {
    const double y = values[i] - lost, t = sum + y;
    lost = t - sum - y;
    sum = t;
  }
  return sum;
}
/* \`size\` different ones of \`n\` numbers, whose probabilities differ: again without the ones found, until there are enough. */
void kernel_np_random_weighted(bitgen_t *bits, int n, int size, long long *made, const double *p, double *space) {
  double *const left = space, *const sums = space + n;
  int *const seen = (int *)(sums + n);
  for (int i = 0; i < n; i++) {
    left[i] = p[i];
    seen[i] = 0;
  }
  for (int found = 0, round = 1; found < size; round++) {
    double sum = 0;
    for (int i = 0; i < found; i++) left[made[i]] = 0;
    for (int i = 0; i < n; i++) sums[i] = sum += left[i];
    for (int i = 0; i < n; i++) sums[i] /= sum;
    for (int i = size - found; i > 0; i--) {
      const double x = next_double(bits);
      int first = 0, end = n;
      while (first < end) {
        const int middle = (first + end) >> 1;
        if (sums[middle] <= x) first = middle + 1;
        else end = middle;
      }
      if (seen[first] == round) continue;
      seen[first] = round;
      made[found++] = first;
    }
  }
}

static binomial_t drawn, drawn_before;
static long long drawn_binomial(bitgen_t *bits, double p, double n) { return random_binomial(bits, p, (int64_t)n, &drawn); }
static long long drawn_legacy_binomial(bitgen_t *bits, double p, double n) {
  return legacy_random_binomial(bits, p, (int64_t)n, &drawn_before);
}
void kernel_np_random_multinomial(bitgen_t *bits, int n, long long *made, double count, const double *p, int size) {
  for (int i = 0; i < n * size; i++) made[i] = 0;
  for (int i = 0; i < n; i++) random_multinomial(bits, (int64_t)count, made + i * size, (double *)p, size, &drawn);
}
void kernel_np_random_legacy_multinomial(bitgen_t *bits, int n, long long *made, double count, const double *p, int size) {
  for (int i = 0; i < n * size; i++) made[i] = 0;
  for (int i = 0; i < n; i++) legacy_random_multinomial(bits, (int64_t)count, made + i * size, (double *)p, size, &drawn_before);
}
/* A row of shares for each draw. NumPy breaks sticks where all of \`alpha\` are small. */
void kernel_np_random_dirichlet(bitgen_t *bits, int n, double *made, const double *alpha, int size, double *sums) {
  double most = 0, sum = 0;
  for (int i = size - 1; i >= 0; i--) {
    if (alpha[i] > most) most = alpha[i];
    sums[i] = sum += alpha[i];
  }
  if (size > 0 && most < 0.1) {
    for (int i = 0; i < n * size; i++) made[i] = 0;
    if (!(sum > 0)) return;
    for (; n > 0; n--, made += size) {
      double rest = 1;
      for (int i = 0; i < size - 1; i++) {
        const double part = random_beta(bits, alpha[i], sums[i + 1]);
        made[i] = rest * part;
        rest *= 1 - part;
        if (sums[i + 1] == 0) break;
      }
      made[size - 1] = rest;
    }
    return;
  }
  for (; n > 0; n--, made += size) {
    double total = 0;
    for (int i = 0; i < size; i++) total += made[i] = random_standard_gamma(bits, alpha[i]);
    const double factor = 1 / total;
    for (int i = 0; i < size; i++) made[i] *= factor;
  }
}
void kernel_np_random_legacy_dirichlet(bitgen_t *bits, int n, double *made, const double *alpha, int size, double *sums) {
  for (; n > 0; n--, made += size) {
    double total = 0;
    for (int i = 0; i < size; i++) total += made[i] = legacy_standard_gamma(&((Twister *)bits)->old, alpha[i]);
    const double factor = 1 / total;
    for (int i = 0; i < size; i++) made[i] *= factor;
  }
}
${DISTRIBUTIONS.flatMap(([name, row]) => [loopOf(name, row.now, row), loopOf(`legacy_${name}`, row.before, row)]).join(
  "\n",
)}
`;
