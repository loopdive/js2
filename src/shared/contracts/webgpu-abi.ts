// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9380) What `navigator.gpu` of a native program (`src/stdlib/webgpu`) asks the graphics library behind the runtime
 * (`src/native/webgpu-c.ts`). The host has one call, `webgpu(operation, address, length)`. The bytes at the address are
 * the operands, little-endian, the last part of them where `more` handed over others first. It answers a number: the new
 * object's, or how many bytes `receive` can fetch. Objects are numbers from 1 on; 0 is none.
 */
export const WEBGPU_OPERATIONS = [
  "more",
  "receive",
  "takeError",
  "requestAdapter",
  "requestDevice",
  "adapterInfo",
  "abilities",
  "destroyDevice",
  "createBuffer",
  "mapBuffer",
  "readMapped",
  "writeMapped",
  "unmapBuffer",
  "destroyBuffer",
  "createShaderModule",
  "createBindGroupLayout",
  "createPipelineLayout",
  "createBindGroup",
  "createComputePipeline",
  "getBindGroupLayout",
  "createCommandEncoder",
  "copyBuffer",
  "clearBuffer",
  "beginComputePass",
  "setPipeline",
  "setBindGroup",
  "dispatch",
  "dispatchIndirect",
  "endPass",
  "finish",
  "submit",
  "writeBuffer",
  "waitForQueue",
] as const;

/** The limits of WebGPU, in the order in which `abilities` answers them; `webgpu.h` has them by the same names. */
export const WEBGPU_LIMITS = [
  "maxTextureDimension1D",
  "maxTextureDimension2D",
  "maxTextureDimension3D",
  "maxTextureArrayLayers",
  "maxBindGroups",
  "maxBindGroupsPlusVertexBuffers",
  "maxBindingsPerBindGroup",
  "maxDynamicUniformBuffersPerPipelineLayout",
  "maxDynamicStorageBuffersPerPipelineLayout",
  "maxSampledTexturesPerShaderStage",
  "maxSamplersPerShaderStage",
  "maxStorageBuffersPerShaderStage",
  "maxStorageTexturesPerShaderStage",
  "maxUniformBuffersPerShaderStage",
  "maxUniformBufferBindingSize",
  "maxStorageBufferBindingSize",
  "minUniformBufferOffsetAlignment",
  "minStorageBufferOffsetAlignment",
  "maxVertexBuffers",
  "maxBufferSize",
  "maxVertexAttributes",
  "maxVertexBufferArrayStride",
  "maxInterStageShaderVariables",
  "maxColorAttachments",
  "maxColorAttachmentBytesPerSample",
  "maxComputeWorkgroupStorageSize",
  "maxComputeInvocationsPerWorkgroup",
  "maxComputeWorkgroupSizeX",
  "maxComputeWorkgroupSizeY",
  "maxComputeWorkgroupSizeZ",
  "maxComputeWorkgroupsPerDimension",
] as const;

/** The features that calculations can use, by their names in JavaScript and in `webgpu.h`. */
export const WEBGPU_FEATURES = {
  "core-features-and-limits": "CoreFeaturesAndLimits",
  "shader-f16": "ShaderF16",
  subgroups: "Subgroups",
} as const;
