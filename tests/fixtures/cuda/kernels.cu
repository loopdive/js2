// Kernels with every way in which threads work together, checked against the same calculation on the main processor.
#include <cublasLt.h>
#include <cuda_runtime.h>
#include <stdio.h>

constexpr int THREADS = 64;
constexpr int GROUPS = 3;
constexpr int COUNT = THREADS * GROUPS;

__global__ void scaled_kernel(float *out, const float *in, float by, int count) {
  int i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i < count) out[i] = in[i] * by + (in[i] > 0.5f ? 1.0f : -expf(-in[i]));
}

/** The sum of each group: over 32 neighbours, then over the group in shared memory of a size that the launch says. */
__global__ void sum_kernel(float *out, const float *in) {
  extern __shared__ float parts[];
  float sum = in[blockIdx.x * blockDim.x + threadIdx.x];
  for (int by = 16; by > 0; by /= 2) sum += __shfl_down_sync(0xffffffff, sum, by);
  if (threadIdx.x % 32 == 0) parts[threadIdx.x / 32] = sum;
  __syncthreads();
  if (threadIdx.x == 0) {
    float all = 0.0f;
    for (unsigned i = 0; i < blockDim.x / 32; i++) all += parts[i];
    out[blockIdx.x] = all;
  }
}

/** Each thread comes to the barrier another number of times, and some passes of the loop have none. */
__global__ void uneven_kernel(float *out) {
  __shared__ float board[THREADS];
  int me = threadIdx.x;
  board[me] = 1.0f;
  __syncthreads();
  float seen = 0.0f;
  for (int round = 0; round < me % 5; round++) {
    if (round == 2) {
      seen += 100.0f;
      continue;
    }
    seen += board[(me + round) % THREADS];
    __syncthreads();
  }
  out[blockIdx.x * blockDim.x + me] = seen;
}

__global__ void histogram_kernel(float *sums, unsigned *counts, const int *bins, int count) {
  int i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= count) return;
  atomicAdd(&sums[bins[i]], 0.5f * bins[i]);
  atomicInc(&counts[bins[i]], 1000);
}

template <class T> T *on_device(const T *from, int count) {
  T *to;
  if (cudaMalloc((void **)&to, count * sizeof(T)) != cudaSuccess) exit(1);
  if (from) cudaMemcpy(to, from, count * sizeof(T), cudaMemcpyHostToDevice);
  else cudaMemset(to, 0, count * sizeof(T));
  return to;
}

template <class T, class F> void check(const char *name, const T *device, int count, F expected) {
  T *found = (T *)malloc(count * sizeof(T));
  cudaMemcpy(found, device, count * sizeof(T), cudaMemcpyDeviceToHost);
  int wrong = 0;
  for (int i = 0; i < count; i++) wrong += !(fabs((double)found[i] - (double)expected(i)) < 1e-4);
  printf("%s: %d of %d wrong\n", name, wrong, count);
  free(found);
}

/** left (columns of `inner` numbers, so transposed) times right, plus what is there. */
void check_product() {
  const int rows = 20, columns = 35, inner = 7;
  float left[rows * inner], right[columns * inner], start[rows * columns];
  for (int i = 0; i < rows * inner; i++) left[i] = (i % 11) * 0.25f;
  for (int i = 0; i < columns * inner; i++) right[i] = (i % 7) - 3.0f;
  for (int i = 0; i < rows * columns; i++) start[i] = i;
  float *out = on_device(start, rows * columns);
  cublasLtHandle_t handle;
  cublasLtCreate(&handle);
  cublasLtMatmulDesc_t operation;
  cublasLtMatmulDescCreate(&operation, CUBLAS_COMPUTE_32F, CUDA_R_32F);
  cublasOperation_t transposed = CUBLAS_OP_T;
  cublasLtMatmulDescSetAttribute(operation, CUBLASLT_MATMUL_DESC_TRANSA, &transposed, sizeof(transposed));
  cublasLtMatrixLayout_t a, b, c;
  cublasLtMatrixLayoutCreate(&a, CUDA_R_32F, inner, rows, inner);
  cublasLtMatrixLayoutCreate(&b, CUDA_R_32F, inner, columns, inner);
  cublasLtMatrixLayoutCreate(&c, CUDA_R_32F, rows, columns, rows);
  float one = 1.0f;
  cublasStatus_t status = cublasLtMatmul(handle, operation, &one, on_device(left, rows * inner), a,
                                         on_device(right, columns * inner), b, &one, out, c, out, c, NULL, NULL, 0, 0);
  if (status != CUBLAS_STATUS_SUCCESS) exit(1);
  check("product", out, rows * columns, [&](int at) {
    float sum = at;
    for (int i = 0; i < inner; i++) sum += left[at % rows * inner + i] * right[at / rows * inner + i];
    return sum;
  });
}

int main() {
  float in[COUNT];
  int bins[COUNT];
  for (int i = 0; i < COUNT; i++) {
    in[i] = (i * 37 % 100) / 64.0f;
    bins[i] = i * i % 10;
  }
  float *numbers = on_device(in, COUNT), *out = on_device<float>(nullptr, COUNT);
  scaled_kernel<<<GROUPS, THREADS>>>(out, numbers, 3.0f, COUNT - 5);
  check("scaled", out, COUNT, [&](int i) {
    return i >= COUNT - 5 ? 0.0f : in[i] * 3.0f + (in[i] > 0.5f ? 1.0f : -expf(-in[i]));
  });
  sum_kernel<<<GROUPS, THREADS, THREADS / 32 * sizeof(float)>>>(out, numbers);
  check("sums", out, GROUPS, [&](int group) {
    float sum = 0.0f;
    for (int i = 0; i < THREADS; i++) sum += in[group * THREADS + i];
    return sum;
  });
  uneven_kernel<<<GROUPS, THREADS>>>(out);
  check("uneven", out, COUNT, [](int i) {
    int rounds = i % THREADS % 5;
    return rounds > 2 ? 100.0f + rounds - 1 : rounds;
  });
  float *sums = on_device<float>(nullptr, 10);
  unsigned *counts = on_device<unsigned>(nullptr, 10);
  histogram_kernel<<<GROUPS, THREADS>>>(sums, counts, on_device(bins, COUNT), COUNT);
  auto hits = [&](int bin) { return (unsigned)std::count(bins, bins + COUNT, bin); };
  check("histogram counts", counts, 10, hits);
  check("histogram sums", sums, 10, [&](int bin) { return hits(bin) * 0.5f * bin; });
  check_product();
  return 0;
}
