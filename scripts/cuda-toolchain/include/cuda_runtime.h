// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * CUDA's interface as clang needs it to read a program, without NVIDIA's software. What only a GPU has is a function
 * that begins with `__gpu_`, which the translation to our IR knows (`src/frontend/cuda/kernels.ts`). The functions of the main
 * processor are in `src/frontend/cuda/runtime.ts`.
 */
#pragma once
#define __host__ __attribute__((host))
#define __device__ __attribute__((device))
#define __global__ __attribute__((global))
#define __shared__ __attribute__((shared))
#define __constant__ __attribute__((constant))
#define __forceinline__ __inline__ __attribute__((always_inline))
#define __launch_bounds__(...)
#define __gpu_together __attribute__((convergent))

#include <assert.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
// These use malloc and free.
#include <algorithm>
#include <utility>

// The C library's headers can take these names away.
#define __host__ __attribute__((host))
#define __device__ __attribute__((device))
#define __global__ __attribute__((global))
#define __shared__ __attribute__((shared))
#define __constant__ __attribute__((constant))
#define __forceinline__ __inline__ __attribute__((always_inline))

struct alignas(16) int4 {
  int x, y, z, w;
};
struct dim3 {
  unsigned x, y, z;
  __host__ __device__ constexpr dim3(unsigned x = 1, unsigned y = 1, unsigned z = 1) : x(x), y(y), z(z) {}
};

// ---- where a thread is ----

extern "C" __device__ unsigned __gpu_index(int which, int axis);
template <int which> struct __gpu_place {
  __declspec(property(get = __x)) unsigned x;
  __declspec(property(get = __y)) unsigned y;
  __declspec(property(get = __z)) unsigned z;
  __device__ unsigned __x() const { return __gpu_index(which, 0); }
  __device__ unsigned __y() const { return __gpu_index(which, 1); }
  __device__ unsigned __z() const { return __gpu_index(which, 2); }
};
extern const __device__ __attribute__((weak)) __gpu_place<0> threadIdx;
extern const __device__ __attribute__((weak)) __gpu_place<1> blockIdx;
extern const __device__ __attribute__((weak)) __gpu_place<2> blockDim;
extern const __device__ __attribute__((weak)) __gpu_place<3> gridDim;

// ---- what threads do together ----

extern "C" {
__device__ __gpu_together void __syncthreads();
__device__ __gpu_together float __gpu_shuffle_xor(float value, int by);
__device__ __gpu_together float __gpu_shuffle_down(float value, int by, int width);
__device__ __gpu_together float __gpu_atomic_add(float *to, float value);
__device__ __gpu_together unsigned __gpu_atomic_inc(unsigned *to, unsigned most);
}
__device__ __forceinline__ float __shfl_xor_sync(unsigned, float value, int by) { return __gpu_shuffle_xor(value, by); }
__device__ __forceinline__ float __shfl_down_sync(unsigned, float value, int by, int width = 32) {
  return __gpu_shuffle_down(value, by, width);
}
/** The exchange carries 32 bits as they are, and nothing wider or narrower. */
template <class T, class... Rest> __device__ T __shfl_xor_sync(unsigned, T, Rest...) = delete;
template <class T, class... Rest> __device__ T __shfl_down_sync(unsigned, T, Rest...) = delete;
#define __GPU_SHUFFLES(T)                                                                                    \
  __device__ __forceinline__ T __shfl_xor_sync(unsigned mask, T value, int by) {                             \
    return __builtin_bit_cast(T, __shfl_xor_sync(mask, __builtin_bit_cast(float, value), by));               \
  }                                                                                                          \
  __device__ __forceinline__ T __shfl_down_sync(unsigned mask, T value, int by, int width = 32) {            \
    return __builtin_bit_cast(T, __shfl_down_sync(mask, __builtin_bit_cast(float, value), by, width));       \
  }
__GPU_SHUFFLES(int)
__GPU_SHUFFLES(unsigned)
__device__ __forceinline__ float atomicAdd(float *to, float value) { return __gpu_atomic_add(to, value); }
__device__ __forceinline__ unsigned atomicInc(unsigned *to, unsigned most) { return __gpu_atomic_inc(to, most); }

// ---- functions on numbers and memory ----

extern "C" __device__ __attribute__((noreturn)) void __assert_fail(const char *, const char *, unsigned, const char *) noexcept;
extern "C" __device__ void *memcpy(void *to, const void *from, size_t size) noexcept {
  return __builtin_memcpy(to, from, size);
}
template <class A, class B> __host__ __device__ constexpr auto min(A a, B b) -> decltype(a + b) { return a < b ? a : b; }
template <class A, class B> __host__ __device__ constexpr auto max(A a, B b) -> decltype(a + b) { return a < b ? b : a; }
__device__ float tanhf(float);
__device__ float coshf(float);
__device__ float expf(float);
__device__ float logf(float);
__device__ float sqrtf(float);
__device__ float rsqrtf(float);
__device__ float fabsf(float);
__device__ float fmaxf(float, float);
__device__ float fminf(float, float);
__device__ float powf(float, float);
__device__ __forceinline__ unsigned __float_as_uint(float value) { return __builtin_bit_cast(unsigned, value); }
__device__ __forceinline__ float __uint_as_float(unsigned value) { return __builtin_bit_cast(float, value); }

/** Loads and stores that say which cache to use, which only NVIDIA's processors have. */
#define __GPU_CACHES(T)                                                       \
  __device__ __forceinline__ T __ldcs(const T *from) { return *from; }        \
  __device__ __forceinline__ void __stcs(T *to, T value) { *to = value; }     \
  __device__ __forceinline__ void __stcg(T *to, T value) { *to = value; }
__GPU_CACHES(float)
__GPU_CACHES(int)
__GPU_CACHES(int4)
__GPU_CACHES(unsigned short)

/** Floats of 16 bits. A program can name them; the translation refuses one that calculates with them. */
struct __half {
  unsigned short x;
  __half() = default;
  __host__ __device__ __half(float);
  __host__ __device__ operator float() const;
};
struct __nv_bfloat16 {
  unsigned short x;
  __nv_bfloat16() = default;
  __host__ __device__ __nv_bfloat16(float);
  __host__ __device__ operator float() const;
};
typedef __half half;
typedef __nv_bfloat16 nv_bfloat16;
__host__ __device__ float __half2float(half);
__host__ __device__ float __bfloat162float(nv_bfloat16);
__device__ nv_bfloat16 __float2bfloat16_rn(float);

// ---- the main processor's side ----

typedef enum cudaError { cudaSuccess = 0, cudaErrorMemoryAllocation = 2 } cudaError_t;
typedef struct __stream *cudaStream_t;
typedef struct __event *cudaEvent_t;
struct cudaDeviceProp {
  char name[256];
  int major, minor, maxThreadsPerMultiProcessor, multiProcessorCount;
  size_t totalGlobalMem;
};
enum cudaMemcpyKind { cudaMemcpyHostToDevice = 1, cudaMemcpyDeviceToHost = 2, cudaMemcpyDeviceToDevice = 3 };
enum cudaMemoryAdvise { cudaMemAdviseSetPreferredLocation = 3 };
enum cudaFuncAttribute { cudaFuncAttributeMaxDynamicSharedMemorySize = 1 };
#define cudaCpuDeviceId ((int)-1)
#define cudaHostAllocWriteCombined 4
#define cudaEventDisableTiming 2

extern "C" {
cudaError_t cudaConfigureCall(dim3 groups, dim3 size, size_t shared = 0, cudaStream_t = 0);
unsigned __cudaPushCallConfiguration(dim3 groups, dim3 size, size_t shared = 0, cudaStream_t = 0);
cudaError_t cudaMalloc(void **, size_t);
cudaError_t cudaFree(void *);
cudaError_t cudaMallocHost(void **, size_t);
cudaError_t cudaFreeHost(void *);
cudaError_t cudaMallocManaged(void **, size_t, unsigned = 1);
cudaError_t cudaMemAdvise(const void *, size_t, cudaMemoryAdvise, int);
cudaError_t cudaMemcpy(void *, const void *, size_t, cudaMemcpyKind);
cudaError_t cudaMemcpyAsync(void *, const void *, size_t, cudaMemcpyKind, cudaStream_t = 0);
cudaError_t cudaMemset(void *, int, size_t);
cudaError_t cudaMemsetAsync(void *, int, size_t, cudaStream_t = 0);
cudaError_t cudaMemGetInfo(size_t *, size_t *);
cudaError_t cudaGetLastError();
const char *cudaGetErrorString(cudaError_t);
cudaError_t cudaSetDevice(int);
cudaError_t cudaGetDeviceProperties(cudaDeviceProp *, int);
cudaError_t cudaDeviceSynchronize();
cudaError_t cudaStreamCreate(cudaStream_t *);
cudaError_t cudaStreamDestroy(cudaStream_t);
cudaError_t cudaStreamSynchronize(cudaStream_t);
cudaError_t cudaStreamWaitEvent(cudaStream_t, cudaEvent_t, unsigned = 0);
cudaError_t cudaEventCreate(cudaEvent_t *);
cudaError_t cudaEventCreateWithFlags(cudaEvent_t *, unsigned);
cudaError_t cudaEventRecord(cudaEvent_t, cudaStream_t = 0);
cudaError_t cudaEventSynchronize(cudaEvent_t);
cudaError_t cudaEventElapsedTime(float *, cudaEvent_t, cudaEvent_t);
cudaError_t cudaEventDestroy(cudaEvent_t);
cudaError_t cudaFuncSetAttribute(const void *, cudaFuncAttribute, int);
cudaError_t cudaProfilerStart();
cudaError_t cudaProfilerStop();
}
template <class T> cudaError_t cudaMallocHost(T **to, size_t size, unsigned = 0) {
  return cudaMallocHost((void **)to, size);
}
inline cudaError_t cudaEventCreate(cudaEvent_t *to, unsigned flags) { return cudaEventCreateWithFlags(to, flags); }
template <class R, class... A> cudaError_t cudaFuncSetAttribute(R (*kernel)(A...), cudaFuncAttribute which, int value) {
  return cudaFuncSetAttribute((const void *)kernel, which, value);
}
