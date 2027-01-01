// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kernels of `../training-kernels.ts` for tensors on the graphics processor: the shaders, and the C that asks for them. */
import type { RowShader, Shader } from "./shaders.js";

export const TRAINING_ELEMENTS: readonly Shader[] = [
  {
    name: "sum",
    takes: "to source count parts",
    count: "count",
    body: `let start = source + place(index, arguments.words[1], arguments.words[2]);
  var all = 0.0;
  for (var i = 0u; i < parts; i++) { all += load(start + place(i, arguments.words[3], arguments.words[4])); }
  store(to + index, all);`,
  },
  {
    // The kinds have the numbers of kernel_map.
    name: "map",
    takes: "to source count kind",
    count: "count",
    body: `let x = load(source + index);
  var y: f32;
  switch (kind) {
    case 0u: { y = log(x); }
    case 1u: { y = sqrt(x); }
    case 2u: { y = tanh(clamp(x, -20.0, 20.0)); }
    case 3u: { y = 1.0 / (1.0 + exp(-x)); }
    case 4u: { y = sin(x); }
    case 5u: { y = cos(x); }
    case 6u: { y = f32(bitcast<i32>(memory[source + index])); }
    case 7u: {
      let exponent = number(4);
      let size = pow(abs(x), exponent);
      y = select(size, -size, x < 0.0 && abs(exponent) % 2.0 == 1.0);
    }
    case 8u: { y = abs(x); }
    case 16u: { y = 0.5 * complementary_error(-0.70710678 * x) + x * 0.3989422804 * exp(-0.5 * x * x); }
    case 17u: {
      let inner = tanh(clamp(0.7978846 * (x + 0.044715 * x * x * x), -20.0, 20.0));
      y = 0.5 * (1.0 + inner) + 0.5 * x * (1.0 - inner * inner) * 0.7978846 * (1.0 + 0.134145 * x * x);
    }
    default: { y = select(0.0, 1.0, x > 0.0); }
  }
  store(to + index, y);`,
  },
  {
    name: "embedding_gradient",
    takes: "to indices gradient count vocabulary size",
    count: "vocabulary * size",
    body: `var sum = 0.0;
  for (var i = 0u; i < count; i++) {
    if (memory[indices + i] == index / size) { sum += load(gradient + i * size + index % size); }
  }
  store(to + index, sum);`,
  },
  {
    // `to` has the probabilities, and becomes their distance from the targets.
    name: "cross_entropy_gradient",
    takes: "to targets rows classes ignored used",
    count: "rows * classes",
    body: `let wanted = memory[targets + index / classes];
  let distance = load(to + index) - select(0.0, 1.0, wanted == index % classes);
  store(to + index, select(distance / load(used), 0.0, wanted == ignored));`,
  },
  {
    name: "sgd",
    takes: "at gradient velocity count",
    count: "count",
    body: `var change = load(gradient + index) + number(6) * load(at + index);
  if (velocity != 0u) {
    change += number(5) * load(velocity + index);
    store(velocity + index, change);
  }
  store(at + index, load(at + index) - number(4) * change);`,
  },
  {
    name: "adam",
    takes: "at gradient means squares count isDecoupled",
    count: "count",
    body: `var value = load(at + index);
  var change = load(gradient + index);
  if (isDecoupled != 0u) { value *= 1.0 - number(6) * number(9); } else { change += number(9) * value; }
  let before = load(means + index);
  let mean = before + number(7) * (change - before);
  let square = (1.0 - number(8)) * load(squares + index) + number(8) * change * change;
  store(means + index, mean);
  store(squares + index, square);
  store(at + index, value - number(6) / number(10) * mean / (sqrt(square) / number(11) + number(12)));`,
  },
];

export const TRAINING_ROWS: readonly RowShader[] = [
  {
    // The loss of each row, and behind all of them whether it counts.
    name: "cross_entropy",
    takes: "firstTo firstSource targets rows n ignored",
    step: "n",
    count: "rows",
    body: `var most = -3.4028234e38;
  for (var i = local; i < n; i += 64u) { most = max(most, load(source + i)); }
  most = greatest(local, most);
  var sum = 0.0;
  for (var i = local; i < n; i += 64u) { sum += exp(load(source + i) - most); }
  let all = total(local, sum);
  if (local != 0u) { return; }
  let wanted = memory[targets + row];
  store(firstTo + row, 0.0);
  store(firstTo + rows + row, 0.0);
  if (wanted == ignored) { return; }
  if (wanted >= n) { memory[PROBLEM] = 1u; return; }
  store(firstTo + row, log(all) - (load(source + wanted) - most));
  store(firstTo + rows + row, 1.0);`,
  },
  {
    name: "layer_norm_gradient",
    takes: "firstTo firstSource gradients scales rows n",
    step: "n",
    count: "rows",
    body: `let gradient = gradients + row * n;
  var sum = 0.0;
  for (var i = local; i < n; i += 64u) { sum += load(source + i); }
  let mean = total(local, sum) / f32(n);
  var squares = 0.0;
  for (var i = local; i < n; i += 64u) { let away = load(source + i) - mean; squares += away * away; }
  let factor = inverseSqrt(total(local, squares) / f32(n) + number(6));
  var parts_sum = 0.0;
  var parts_along = 0.0;
  for (var i = local; i < n; i += 64u) {
    var part = load(gradient + i);
    if (scales != 0u) { part *= load(scales + i); }
    parts_sum += part;
    parts_along += part * (load(source + i) - mean) * factor;
  }
  let middle = total(local, parts_sum) / f32(n);
  let along = total(local, parts_along) / f32(n);
  for (var i = local; i < n; i += 64u) {
    var part = load(gradient + i);
    if (scales != 0u) { part *= load(scales + i); }
    store(to + i, factor * (part - middle - (load(source + i) - mean) * factor * along));
  }`,
  },
];

export const TRAINING_REQUESTS = String.raw`
void webgpu_sum(float *to, const float *from, SHAPE, STEPS(from), int e, int f, int g, int h, int e_step, int f_step, int g_step, int h_step) {
  EACH_ELEMENT(sum, SIZE, ELEMENT(to), ELEMENT(from), SIZE, e * f * g * h, SIZES, ALL(from), e, f, g, h, e_step, f_step, g_step, h_step)
}
void webgpu_map(int kind, float *to, const float *x, int count, double extra) {
  float number = extra;
  EACH_ELEMENT(map, count, ELEMENT(to), ELEMENT(x), count, kind, BITS(number))
}
void webgpu_embedding_gradient(float *to, const int *indices, const float *gradient, int count, int vocabulary, int size) {
  EACH_ELEMENT(embedding_gradient, vocabulary * size, ELEMENT(to), ELEMENT(indices), ELEMENT(gradient), count, vocabulary, size)
}
static void sum_of_all(float *to, const float *from, int count) {
  webgpu_sum(to, from, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, count, 0, 0, 0, 1);
}
/* The losses of the rows, and behind them which of the rows count. */
static float *losses_of(const float *logits, const int *targets, int rows, int classes, int ignored) {
  float *losses = webgpu_allocate(2 * rows);
  RUN(cross_entropy, rows, ELEMENT(losses), ELEMENT(logits), ELEMENT(targets), rows, classes, ignored)
  return losses;
}
/* The next download reports a target that is no class. */
int webgpu_cross_entropy(float *to, const float *logits, const int *targets, int rows, int classes, int ignored) {
  void *start = webgpu_mark();
  float *losses = losses_of(logits, targets, rows, classes, ignored);
  float *all = webgpu_allocate(1), *used = webgpu_allocate(1);
  sum_of_all(all, losses, rows);
  sum_of_all(used, losses + rows, rows);
  webgpu_combine(3, to, all, used, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0);
  webgpu_reset(start);
  return 1;
}
void webgpu_cross_entropy_gradient(float *to, const float *logits, const int *targets, int rows, int classes, int ignored) {
  void *start = webgpu_mark();
  float *losses = losses_of(logits, targets, rows, classes, ignored), *used = webgpu_allocate(1);
  sum_of_all(used, losses + rows, rows);
  webgpu_softmax(to, logits, rows, classes);
  EACH_ELEMENT(cross_entropy_gradient, rows * classes, ELEMENT(to), ELEMENT(targets), rows, classes, ignored, ELEMENT(used))
  webgpu_reset(start);
}
void webgpu_layer_norm_gradient(float *to, const float *x, const float *gradient, const float *scale, int rows, int n, double epsilon) {
  float small = epsilon;
  RUN(layer_norm_gradient, rows, ELEMENT(to), ELEMENT(x), ELEMENT(gradient), ELEMENT(scale), rows, n, BITS(small))
}
void webgpu_sgd(float *at, const float *gradient, float *velocity, int count, double rate, double momentum, double decay) {
  float a = rate, b = momentum, c = decay;
  EACH_ELEMENT(sgd, count, ELEMENT(at), ELEMENT(gradient), ELEMENT(velocity), count, BITS(a), BITS(b), BITS(c))
}
void webgpu_adam(float *at, const float *gradient, float *means, float *squares, int count, double rate, double one_beta,
                 double two_beta, double epsilon, double decay, double one_correction, double two_correction, int is_decoupled) {
  float a = rate, one = 1 - one_beta, two = 1 - two_beta, b = decay, c = one_correction, root = sqrt(two_correction), small = epsilon;
  EACH_ELEMENT(adam, count, ELEMENT(at), ELEMENT(gradient), ELEMENT(means), ELEMENT(squares), count, is_decoupled, BITS(a),
               BITS(one), BITS(two), BITS(b), BITS(c), BITS(root), BITS(small))
}
`;
