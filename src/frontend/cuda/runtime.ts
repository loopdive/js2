// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * CUDA's functions for the main processor, in the C that our C frontend translates, on top of a few that begin with
 * `__webgpu_` and are the host's. Addresses of the device are numbers of bytes in one buffer, which this divides.
 */
export const RUNTIME = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* ---- the host's functions ---- */
/* Makes the memory of the device at least that large; zero if it cannot. */
int __webgpu_reserve(unsigned long size);
unsigned long __webgpu_limit(void);
void __webgpu_write(unsigned long to, const void *from, unsigned long size);
void __webgpu_read(void *to, unsigned long from, unsigned long size);
void __webgpu_copy(unsigned long to, unsigned long from, unsigned long size);
void __webgpu_fill(unsigned long to, int byte, unsigned long size);
/* sizes: the groups, the threads of one, each in three directions, and the bytes that they share. */
void __webgpu_launch(int kernel, const unsigned int *arguments, int count, const unsigned int *sizes);
/* Waits until the device has done everything. */
void __webgpu_finish(void);

/* ---- memory of the device ---- */
#define __ALIGNMENT 256
struct __piece { unsigned long at; unsigned long size; int used; struct __piece *next; };
/* The first bytes stay empty, because the address zero means none. */
static struct __piece __first_piece = {0, __ALIGNMENT, 1, NULL};
static int __last_error = 0;

int cudaMalloc(void **to, size_t size) {
  size = (size + __ALIGNMENT - 1) / __ALIGNMENT * __ALIGNMENT;
  struct __piece *last = &__first_piece;
  for (struct __piece *piece = last; piece; piece = piece->next) {
    last = piece;
    if (piece->used || piece->size < size) continue;
    if (piece->size > size) {
      struct __piece *rest = malloc(sizeof(struct __piece));
      rest->at = piece->at + size;
      rest->size = piece->size - size;
      rest->used = 0;
      rest->next = piece->next;
      piece->next = rest;
      piece->size = size;
    }
    piece->used = 1;
    *to = (void *)piece->at;
    return 0;
  }
  unsigned long at = last->at + last->size;
  if (at + size < at || !__webgpu_reserve(at + size)) return __last_error = 2;
  struct __piece *piece = malloc(sizeof(struct __piece));
  piece->at = at;
  piece->size = size;
  piece->used = 1;
  piece->next = NULL;
  last->next = piece;
  *to = (void *)at;
  return 0;
}
int cudaFree(void *address) {
  for (struct __piece *piece = &__first_piece; piece->next; piece = piece->next) {
    struct __piece *found = piece->next;
    if (found->at != (unsigned long)address) continue;
    found->used = 0;
    while (found->next && !found->next->used) {
      struct __piece *behind = found->next;
      found->size += behind->size;
      found->next = behind->next;
      free(behind);
    }
    if (piece->used == 0) {
      piece->size += found->size;
      piece->next = found->next;
      free(found);
    }
    return 0;
  }
  return 0;
}
int cudaMemGetInfo(size_t *left, size_t *total) {
  unsigned long used = 0;
  for (struct __piece *piece = &__first_piece; piece; piece = piece->next) if (piece->used) used += piece->size;
  *total = __webgpu_limit();
  *left = *total - used;
  return 0;
}
int cudaMallocHost(void **to, size_t size) { *to = malloc(size); return *to ? 0 : 2; }
int cudaFreeHost(void *address) { free(address); return 0; }
/* Memory for both processors lies in that of the main one, because it cannot see the device's. The device can use it
   no more than the reverse, so a program that wants that is stopped. */
struct __managed { unsigned long at; unsigned long size; struct __managed *next; };
static struct __managed *__all_managed = NULL;

int cudaMallocManaged(void **to, size_t size, unsigned int flags) {
  if (cudaMallocHost(to, size)) return __last_error = 2;
  struct __managed *made = malloc(sizeof(struct __managed));
  made->at = (unsigned long)*to;
  made->size = size;
  made->next = __all_managed;
  __all_managed = made;
  return 0;
}
static unsigned long __on_device(unsigned long address) {
  for (struct __managed *piece = __all_managed; piece; piece = piece->next)
    if (address - piece->at < piece->size) {
      fprintf(stderr, "the device cannot use memory of cudaMallocManaged\n");
      exit(1);
    }
  return address;
}
int cudaMemAdvise(const void *address, size_t size, int advice, int device) { return 0; }

int cudaMemcpy(void *to, const void *from, size_t size, int kind) {
  if (kind == 1) __webgpu_write(__on_device((unsigned long)to), from, size);
  else if (kind == 2) __webgpu_read(to, __on_device((unsigned long)from), size);
  else if (kind == 3) __webgpu_copy(__on_device((unsigned long)to), __on_device((unsigned long)from), size);
  else memcpy(to, from, size);
  return 0;
}
int cudaMemcpyAsync(void *to, const void *from, size_t size, int kind, void *stream) {
  return cudaMemcpy(to, from, size, kind);
}
int cudaMemset(void *to, int byte, size_t size) {
  __webgpu_fill(__on_device((unsigned long)to), byte, size);
  return 0;
}
int cudaMemsetAsync(void *to, int byte, size_t size, void *stream) { return cudaMemset(to, byte, size); }

/* ---- kernels ---- */
struct __dim3 { unsigned int x, y, z; };
#define __MOST_ARGUMENTS 64
static unsigned int __sizes[7];
static unsigned int __arguments[__MOST_ARGUMENTS];
static int __argument_count;

int cudaConfigureCall(struct __dim3 groups, struct __dim3 size, size_t shared, void *stream) {
  __sizes[0] = groups.x; __sizes[1] = groups.y; __sizes[2] = groups.z;
  __sizes[3] = size.x; __sizes[4] = size.y; __sizes[5] = size.z;
  __sizes[6] = shared;
  __argument_count = 0;
  return 0;
}
/* Each argument takes a word, whatever its size. */
int cudaSetupArgument(const void *from, size_t size, size_t offset) {
  if (size > 4 || __argument_count == __MOST_ARGUMENTS) {
    fprintf(stderr, "a kernel has an argument of %d bytes, or too many\n", (int)size);
    exit(1);
  }
  unsigned int word = 0;
  memcpy(&word, from, size);
  __arguments[__argument_count++] = __on_device(word);
  return 0;
}
int cudaLaunch(const void *kernel) {
  __webgpu_launch((int)(unsigned long)kernel, __arguments, __argument_count, __sizes);
  return 0;
}
int cudaFuncSetAttribute(const void *kernel, int which, int value) { return 0; }

/* ---- the device, streams and events ---- */
struct cudaDeviceProp {
  char name[256];
  int major, minor, maxThreadsPerMultiProcessor, multiProcessorCount;
  size_t totalGlobalMem;
};
int cudaSetDevice(int device) { return 0; }
/* Programs only divide work by these numbers. */
int cudaGetDeviceProperties(struct cudaDeviceProp *to, int device) {
  memset(to, 0, sizeof(struct cudaDeviceProp));
  strcpy(to->name, "WebGPU");
  to->major = 8;
  to->maxThreadsPerMultiProcessor = 2048;
  to->multiProcessorCount = 8;
  to->totalGlobalMem = __webgpu_limit();
  return 0;
}
int cudaGetLastError(void) { int error = __last_error; __last_error = 0; return error; }
const char *cudaGetErrorString(int error) { return error == 2 ? "out of memory" : "no error"; }
int cudaDeviceSynchronize(void) { __webgpu_finish(); return 0; }

/* Everything runs in the order in which it was asked for, so all streams are one. */
int cudaStreamCreate(void **to) { *to = NULL; return 0; }
int cudaStreamDestroy(void *stream) { return 0; }
int cudaStreamSynchronize(void *stream) { return cudaDeviceSynchronize(); }
int cudaStreamWaitEvent(void *stream, void *event, unsigned int flags) { return 0; }

int cudaEventCreate(void **to) { *to = malloc(sizeof(struct timespec)); return 0; }
int cudaEventCreateWithFlags(void **to, unsigned int flags) { return cudaEventCreate(to); }
int cudaEventRecord(void *event, void *stream) {
  __webgpu_finish();
  clock_gettime(CLOCK_MONOTONIC, event);
  return 0;
}
int cudaEventSynchronize(void *event) { return 0; }
int cudaEventElapsedTime(float *to, void *start, void *end) {
  struct timespec *from = start, *until = end;
  *to = (until->tv_sec - from->tv_sec) * 1e3 + (until->tv_nsec - from->tv_nsec) * 1e-6;
  return 0;
}
int cudaEventDestroy(void *event) { free(event); return 0; }
int cudaProfilerStart(void) { return 0; }
int cudaProfilerStop(void) { return 0; }
int nvtxRangePush(const char *name) { return 0; }
int nvtxRangePop(void) { return 0; }
void nvtxNameCudaStreamA(void *stream, const char *name) {}
void nvtxNameCudaEventA(void *event, const char *name) {}
`;
