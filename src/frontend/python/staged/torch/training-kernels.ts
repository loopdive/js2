// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kernels that training needs besides those of `kernels.ts`: sums, more functions, derivatives and optimizers. */

/** What `map` calculates, by the numbers that tensors.ts and operations.ts give it. */
export const TRAINING_KERNELS = String.raw`
float __pytorch_erff(float x);
void __pytorch_random_integers(int *to, int count, int from, unsigned range);

/* For each element of a tensor of the size a to d the sum of e * f * g * h others. */
void kernel_sum(float *to, const float *from, SHAPE, STEPS(from), int e, int f, int g, int h, int e_step, int f_step, int g_step, int h_step) {
  EACH {
    const float *start = &AT(from);
    double sum = 0;
    for (int m = 0; m < e; m++) for (int n = 0; n < f; n++) for (int o = 0; o < g; o++) for (int p = 0; p < h; p++)
      sum += start[m * e_step + n * f_step + o * g_step + p * h_step];
    *to++ = sum;
  }
}

void kernel_map(int kind, float *to, const float *x, int count, double extra) {
  for (int i = 0; i < count; i++) {
    double v = kind == 6 ? 0 : x[i], inner, slope;
    switch (kind) {
      case 0: to[i] = log(v); break;
      case 1: to[i] = sqrt(v); break;
      case 2: to[i] = tanh(v); break;
      case 3: to[i] = 1 / (1 + exp(-v)); break;
      case 4: to[i] = sin(v); break;
      case 5: to[i] = cos(v); break;
      case 6: to[i] = ((const int *)x)[i]; break;
      case 7: to[i] = pow(v, extra); break;
      case 8: to[i] = fabs(v); break;
      /* The derivatives of gelu, gelu_tanh and relu. */
      case 16:
        to[i] = 0.5 * (1 + __pytorch_erff(v * 0.70710678118654752440)) + v * 0.39894228040143267794 * exp(-0.5 * v * v);
        break;
      case 17:
        inner = tanh(0.79788456080286535588 * (v + 0.044715 * v * v * v));
        slope = 0.79788456080286535588 * (1 + 0.134145 * v * v);
        to[i] = 0.5 * (1 + inner) + 0.5 * v * (1 - inner * inner) * slope;
        break;
      default: to[i] = v > 0; break;
    }
  }
}

/* The gradient of the table from those of the rows that were taken from it. */
void kernel_embedding_gradient(float *to, const int *indices, const float *gradient, int count, int vocabulary, int size) {
  memset(to, 0, vocabulary * size * 4);
  for (int i = 0; i < count; i++)
    for (int j = 0; j < size; j++) to[indices[i] * size + j] += gradient[i * size + j];
}
void kernel_cross_entropy_gradient(float *to, const float *logits, const int *targets, int rows, int classes, int ignored) {
  int count = 0;
  kernel_softmax(to, logits, rows, classes);
  for (int row = 0; row < rows; row++) count += targets[row] != ignored;
  for (int row = 0; row < rows; row++, to += classes) {
    if (targets[row] != ignored) to[targets[row]] -= 1;
    for (int i = 0; i < classes; i++) to[i] = targets[row] == ignored ? 0 : to[i] / count;
  }
}
void kernel_layer_norm_gradient(float *to, const float *x, const float *gradient, const float *scale, int rows, int n, double epsilon) {
  for (int row = 0; row < rows; row++, to += n, x += n, gradient += n) {
    double sum = 0, squares = 0, mean_gradient = 0, along = 0;
    for (int i = 0; i < n; i++) sum += x[i];
    double mean = sum / n;
    for (int i = 0; i < n; i++) squares += (x[i] - mean) * (x[i] - mean);
    double factor = 1 / sqrt(squares / n + epsilon);
    for (int i = 0; i < n; i++) {
      double part = scale ? gradient[i] * scale[i] : gradient[i];
      mean_gradient += part / n;
      along += part * (x[i] - mean) * factor / n;
    }
    for (int i = 0; i < n; i++) {
      double part = scale ? gradient[i] * scale[i] : gradient[i];
      to[i] = factor * (part - mean_gradient - (x[i] - mean) * factor * along);
    }
  }
}

/* The velocity can be missing. */
void kernel_sgd(float *at, const float *gradient, float *velocity, int count, double rate, double momentum, double decay) {
  for (int i = 0; i < count; i++) {
    float change = gradient[i] + (float)decay * at[i];
    if (velocity) change = velocity[i] = (float)momentum * velocity[i] + change;
    at[i] -= (float)rate * change;
  }
}
/* The corrections are 1 - beta ** step. */
void kernel_adam(float *at, const float *gradient, float *means, float *squares, int count, double rate, double one_beta,
                 double two_beta, double epsilon, double decay, double one_correction, double two_correction, int is_decoupled) {
  float step = rate / one_correction, root = sqrt(two_correction), small = epsilon;
  float one = 1 - one_beta, two = 1 - two_beta, second = two_beta;
  float shrink = 1 - rate * decay;
  for (int i = 0; i < count; i++) {
    float change = gradient[i];
    if (is_decoupled) at[i] *= shrink;
    else change += (float)decay * at[i];
    means[i] += one * (change - means[i]);
    squares[i] = second * squares[i] + two * change * change;
    at[i] -= step * means[i] / (sqrtf(squares[i]) / root + small);
  }
}

void kernel_random_integers(int *to, int count, int from, int range) {
  __pytorch_random_integers(to, count, from, range);
}
`;
