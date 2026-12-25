// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of cuBLASLt that multiplies matrices, with a kernel of our own. Matrices lie column by column. */
#pragma once
#include <cublas_v2.h>

enum cublasLtMatmulDescAttributes_t {
  CUBLASLT_MATMUL_DESC_TRANSA,
  CUBLASLT_MATMUL_DESC_TRANSB,
  CUBLASLT_MATMUL_DESC_EPILOGUE,
  CUBLASLT_MATMUL_DESC_EPILOGUE_AUX_POINTER,
  CUBLASLT_MATMUL_DESC_BIAS_POINTER,
  CUBLASLT_MATMUL_DESC_EPILOGUE_AUX_LD,
  CUBLASLT_MATMUL_DESC_BIAS_DATA_TYPE,
  CUBLASLT_MATMUL_DESC_SCALE_TYPE
};
enum cublasLtMatrixLayoutAttribute_t {
  CUBLASLT_MATRIX_LAYOUT_BATCH_COUNT,
  CUBLASLT_MATRIX_LAYOUT_STRIDED_BATCH_OFFSET
};
enum cublasLtMatmulPreferenceAttributes_t { CUBLASLT_MATMUL_PREF_MAX_WORKSPACE_BYTES };
/** What happens to the product: only the first two are supported. */
enum cublasLtEpilogue_t {
  CUBLASLT_EPILOGUE_DEFAULT = 0,
  CUBLASLT_EPILOGUE_BIAS = 4,
  CUBLASLT_EPILOGUE_RELU = 2,
  CUBLASLT_EPILOGUE_RELU_BIAS = 6,
  CUBLASLT_EPILOGUE_GELU = 32,
  CUBLASLT_EPILOGUE_GELU_BIAS = 36,
  CUBLASLT_EPILOGUE_DGELU = 128,
  CUBLASLT_EPILOGUE_BGRADB = 512,
  CUBLASLT_EPILOGUE_GELU_AUX = 1056,
  CUBLASLT_EPILOGUE_GELU_AUX_BIAS = 1060
};

struct __cublas_operation {
  cublasOperation_t left, right;
  cublasLtEpilogue_t epilogue;
  const float *bias;
};
struct __cublas_layout {
  int rows, columns, distance, batches, stride;
};
typedef struct __cublas_context *cublasLtHandle_t;
typedef __cublas_operation *cublasLtMatmulDesc_t;
typedef __cublas_layout *cublasLtMatrixLayout_t;
typedef struct __cublas_preference *cublasLtMatmulPreference_t;
typedef char cublasLtMatmulAlgo_t[64];
typedef struct {
  size_t workspaceSize;
  char algo[64];
} cublasLtMatmulHeuristicResult_t;

/** How a matrix is read: from one row to the next, from one column to the next, and from one of a batch to the next. */
struct __cublas_steps {
  int row, column, batch;
};

/** The side of the squares that a group of threads multiplies at once. */
#define __CUBLAS_TILE 16

/** `out = left * right + bias`, on top of what is there if `adds`. Each group makes a square of the result. */
inline __global__ void __cublas_multiply(float *out, const float *left, const float *right, const float *bias,
                                         int rows, int columns, int inner, int out_distance, int out_stride,
                                         int left_row, int left_column, int left_batch, int right_row,
                                         int right_column, int right_batch, int adds) {
  __shared__ float left_tile[__CUBLAS_TILE][__CUBLAS_TILE];
  __shared__ float right_tile[__CUBLAS_TILE][__CUBLAS_TILE];
  const int x = threadIdx.x, y = threadIdx.y;
  const int row = blockIdx.x * __CUBLAS_TILE + y, column = blockIdx.y * __CUBLAS_TILE + x;
  const float *left_line = left + blockIdx.z * left_batch + row * left_row;
  const float *right_line = right + blockIdx.z * right_batch + (blockIdx.y * __CUBLAS_TILE + y) * right_column;
  float sum = 0.0f;
  for (int start = 0; start < inner; start += __CUBLAS_TILE) {
    const int at = start + x;
    left_tile[y][x] = row < rows && at < inner ? left_line[at * left_column] : 0.0f;
    right_tile[y][x] = blockIdx.y * __CUBLAS_TILE + y < columns && at < inner ? right_line[at * right_row] : 0.0f;
    __syncthreads();
    for (int k = 0; k < __CUBLAS_TILE; k++) sum += left_tile[y][k] * right_tile[x][k];
    __syncthreads();
  }
  if (row >= rows || column >= columns) return;
  if (bias) sum += bias[row];
  float *to = out + blockIdx.z * out_stride + column * out_distance + row;
  *to = adds ? *to + sum : sum;
}

inline cublasStatus_t cublasLtCreate(cublasLtHandle_t *to) {
  *to = 0;
  return CUBLAS_STATUS_SUCCESS;
}
inline cublasStatus_t cublasLtDestroy(cublasLtHandle_t) { return CUBLAS_STATUS_SUCCESS; }
inline cublasStatus_t cublasLtMatmulPreferenceCreate(cublasLtMatmulPreference_t *to) {
  *to = 0;
  return CUBLAS_STATUS_SUCCESS;
}
inline cublasStatus_t cublasLtMatmulPreferenceDestroy(cublasLtMatmulPreference_t) { return CUBLAS_STATUS_SUCCESS; }
inline cublasStatus_t cublasLtMatmulPreferenceSetAttribute(cublasLtMatmulPreference_t,
                                                           cublasLtMatmulPreferenceAttributes_t, const void *, size_t) {
  return CUBLAS_STATUS_SUCCESS;
}

inline cublasStatus_t cublasLtMatmulDescCreate(cublasLtMatmulDesc_t *to, cublasComputeType_t, cublasDataType_t scale) {
  *to = new __cublas_operation{CUBLAS_OP_N, CUBLAS_OP_N, CUBLASLT_EPILOGUE_DEFAULT, 0};
  return scale == CUDA_R_32F ? CUBLAS_STATUS_SUCCESS : CUBLAS_STATUS_NOT_SUPPORTED;
}
inline cublasStatus_t cublasLtMatmulDescDestroy(cublasLtMatmulDesc_t operation) {
  delete operation;
  return CUBLAS_STATUS_SUCCESS;
}
inline cublasStatus_t cublasLtMatmulDescSetAttribute(cublasLtMatmulDesc_t operation,
                                                     cublasLtMatmulDescAttributes_t which, const void *value, size_t) {
  switch (which) {
  case CUBLASLT_MATMUL_DESC_TRANSA: operation->left = *(const cublasOperation_t *)value; break;
  case CUBLASLT_MATMUL_DESC_TRANSB: operation->right = *(const cublasOperation_t *)value; break;
  case CUBLASLT_MATMUL_DESC_EPILOGUE: operation->epilogue = *(const cublasLtEpilogue_t *)value; break;
  case CUBLASLT_MATMUL_DESC_BIAS_POINTER: operation->bias = *(const float *const *)value; break;
  default: break;
  }
  return CUBLAS_STATUS_SUCCESS;
}

inline cublasStatus_t cublasLtMatrixLayoutCreate(cublasLtMatrixLayout_t *to, cublasDataType_t type, uint64_t rows,
                                                 uint64_t columns, int64_t distance) {
  *to = new __cublas_layout{(int)rows, (int)columns, (int)distance, 1, 0};
  return type == CUDA_R_32F ? CUBLAS_STATUS_SUCCESS : CUBLAS_STATUS_NOT_SUPPORTED;
}
inline cublasStatus_t cublasLtMatrixLayoutDestroy(cublasLtMatrixLayout_t layout) {
  delete layout;
  return CUBLAS_STATUS_SUCCESS;
}
inline cublasStatus_t cublasLtMatrixLayoutSetAttribute(cublasLtMatrixLayout_t layout,
                                                       cublasLtMatrixLayoutAttribute_t which, const void *value,
                                                       size_t) {
  // The offset has 64 bits, of which a program with addresses of 32 bits only gives the low ones.
  (which == CUBLASLT_MATRIX_LAYOUT_BATCH_COUNT ? layout->batches : layout->stride) = *(const int *)value;
  return CUBLAS_STATUS_SUCCESS;
}

inline cublasStatus_t cublasLtMatmulAlgoGetHeuristic(cublasLtHandle_t, cublasLtMatmulDesc_t, cublasLtMatrixLayout_t,
                                                     cublasLtMatrixLayout_t, cublasLtMatrixLayout_t,
                                                     cublasLtMatrixLayout_t, cublasLtMatmulPreference_t, int,
                                                     cublasLtMatmulHeuristicResult_t *, int *found) {
  *found = 1;
  return CUBLAS_STATUS_SUCCESS;
}

inline __cublas_steps __cublas_steps_of(const __cublas_layout *layout, cublasOperation_t operation) {
  const int across = layout->distance;
  return operation == CUBLAS_OP_T ? __cublas_steps{across, 1, layout->stride} : __cublas_steps{1, across, layout->stride};
}

inline cublasStatus_t cublasLtMatmul(cublasLtHandle_t, cublasLtMatmulDesc_t operation, const void *alpha,
                                     const void *left, cublasLtMatrixLayout_t left_layout, const void *right,
                                     cublasLtMatrixLayout_t right_layout, const void *beta, const void *added,
                                     cublasLtMatrixLayout_t, void *out, cublasLtMatrixLayout_t out_layout,
                                     const void *, void *, size_t, cudaStream_t stream) {
  const float keeps = *(const float *)beta;
  const bool has_bias = operation->epilogue == CUBLASLT_EPILOGUE_BIAS;
  if (*(const float *)alpha != 1.0f || (keeps != 0.0f && keeps != 1.0f) || added != out) return CUBLAS_STATUS_NOT_SUPPORTED;
  if (!has_bias && operation->epilogue != CUBLASLT_EPILOGUE_DEFAULT) return CUBLAS_STATUS_NOT_SUPPORTED;
  const int inner = operation->left == CUBLAS_OP_T ? left_layout->rows : left_layout->columns;
  const __cublas_steps l = __cublas_steps_of(left_layout, operation->left);
  const __cublas_steps r = __cublas_steps_of(right_layout, operation->right);
  const int rows = out_layout->rows, columns = out_layout->columns;
  const dim3 groups((rows + __CUBLAS_TILE - 1) / __CUBLAS_TILE, (columns + __CUBLAS_TILE - 1) / __CUBLAS_TILE,
                    out_layout->batches);
  __cublas_multiply<<<groups, dim3(__CUBLAS_TILE, __CUBLAS_TILE), 0, stream>>>(
      (float *)out, (const float *)left, (const float *)right, has_bias ? operation->bias : 0, rows, columns, inner,
      out_layout->distance, out_layout->stride, l.row, l.column, l.batch, r.row, r.column, r.batch, keeps != 0.0f);
  return CUBLAS_STATUS_SUCCESS;
}
