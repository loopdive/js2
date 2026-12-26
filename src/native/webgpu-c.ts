// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9529) What `navigator.gpu` asks (`webgpu-abi.ts`), over wgpu-native's implementation of the standard `webgpu.h`.

import { WEBGPU_FEATURES, WEBGPU_LIMITS, WEBGPU_OPERATIONS } from "../shared/contracts/webgpu-abi.js";

const list = (name: string, rows: readonly string[]): string =>
  `#define ${name}(X) ${rows.map((row) => `X(${row})`).join(" ")}\n`;

export const WEBGPU_RUNTIME_C = `
/* WebGPU */
#if __has_include(<webgpu/wgpu.h>)
#include <webgpu/wgpu.h>
#else
#include <wgpu.h>
#endif
enum { ${WEBGPU_OPERATIONS.map((name) => `GPU_${name}`).join(", ")} };
${list("GPU_LIMITS", WEBGPU_LIMITS)}${list("GPU_FEATURES", Object.values(WEBGPU_FEATURES))}${String.raw`
#define GPU_FEATURE(NAME) WGPUFeatureName_##NAME,
static const WGPUFeatureName gpu_features[] = {GPU_FEATURES(GPU_FEATURE)};
#define GPU_FEATURE_COUNT (sizeof gpu_features / sizeof *gpu_features)

/* Bytes that arrive or leave in parts. */
typedef struct { u8 *data; size_t length, room, at; } gpu_bytes;
static gpu_bytes gpu_request, gpu_answer, gpu_errors;
static void *gpu_allocate(void *old, size_t size) {
  void *result = realloc(old, size ? size : 1);
  if (!result) trap("out of memory");
  return result;
}
static void gpu_put(gpu_bytes *to, const void *from, size_t length) {
  if (to->length + length > to->room) to->data = gpu_allocate(to->data, to->room = 2 * to->room + length);
  if (length) memcpy(to->data + to->length, from, length);
  to->length += length;
}
static void gpu_put_word(gpu_bytes *to, u32 value) { gpu_put(to, &value, 4); }
static void gpu_put_size(gpu_bytes *to, u64 value) { gpu_put(to, &value, 8); }
static void gpu_put_text(gpu_bytes *to, WGPUStringView text) {
  size_t length = !text.data ? 0 : text.length == WGPU_STRLEN ? strlen(text.data) : text.length;
  gpu_put_word(to, (u32)length);
  gpu_put(to, text.data, length);
}
static const u8 *gpu_next(size_t length) {
  if (length > gpu_request.length - gpu_request.at) trap("a call of WebGPU lacks an operand");
  gpu_request.at += length;
  return gpu_request.data + gpu_request.at - length;
}
static u32 gpu_word(void) { return load_u32(gpu_next(4)); }
static u64 gpu_size(void) { return load_u64(gpu_next(8)); }
/* The operands stay where they are until the operation is done. */
static WGPUStringView gpu_text(void) {
  u32 length = gpu_word();
  return (WGPUStringView){(const char *)gpu_next(length), length};
}
static void *gpu_array(u32 count, size_t size) {
  void *array = calloc(count ? count : 1, size);
  if (!array) trap("out of memory");
  return array;
}

/* The program's objects by number. A number is not used again. */
#define GPU_KINDS(X) X(Adapter) X(Device) X(Buffer) X(ShaderModule) X(BindGroupLayout) X(PipelineLayout) X(BindGroup) \
  X(ComputePipeline) X(CommandEncoder) X(ComputePassEncoder) X(CommandBuffer)
#define GPU_KIND(NAME) GPU_KIND_##NAME,
typedef enum { GPU_NONE, GPU_KINDS(GPU_KIND) } gpu_kind;
typedef struct { void *object; gpu_kind kind; } gpu_entry;
static gpu_entry *gpu_objects;
static u32 gpu_count = 1, gpu_room;
static u32 gpu_new(gpu_kind kind, void *object) {
  if (!object) return 0;
  if (gpu_count >= gpu_room) gpu_objects = gpu_allocate(gpu_objects, sizeof *gpu_objects * (gpu_room = 2 * gpu_room + 64));
  gpu_objects[gpu_count] = (gpu_entry){object, kind};
  return gpu_count++;
}
static gpu_entry *gpu_find(gpu_kind kind, u32 number) {
  if (!number || number >= gpu_count || (gpu_objects[number].kind != kind && gpu_objects[number].kind))
    trap("a call of WebGPU got a wrong kind of object");
  return &gpu_objects[number];
}
#define GPU_GET(KIND) ((WGPU##KIND)gpu_live(gpu_find(GPU_KIND_##KIND, gpu_word())))
#define GPU_NEW(KIND, OBJECT) gpu_new(GPU_KIND_##KIND, OBJECT)
/* What an operation used up stays in the list without its object. */
static void *gpu_live(gpu_entry *entry) {
  if (!entry->object) trap("a call of WebGPU got an encoder that has ended or commands that were submitted");
  return entry->object;
}
/* The object, or none for the number 0. */
static void *gpu_optional(gpu_kind kind) {
  u32 number = gpu_word();
  return number ? gpu_live(gpu_find(kind, number)) : 0;
}
static void *gpu_take(gpu_kind kind) {
  gpu_entry *entry = gpu_find(kind, gpu_word());
  void *object = gpu_live(entry);
  *entry = (gpu_entry){0, GPU_NONE};
  return object;
}

/* Errors: the number of the device or 0, the kind, the text. */
static void gpu_report(u32 device, WGPUErrorType type, WGPUStringView message) {
  gpu_put_word(&gpu_errors, device);
  gpu_put_word(&gpu_errors, type);
  gpu_put_text(&gpu_errors, message);
}
static void on_gpu_error(const WGPUDevice *device, WGPUErrorType type, WGPUStringView message, void *number, void *unused) {
  gpu_report((u32)(uintptr_t)number, type, message);
}
static void on_gpu_adapter(WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void *result, void *unused) {
  if (status == WGPURequestAdapterStatus_Success) *(WGPUAdapter *)result = adapter;
}
static void on_gpu_device(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void *result, void *unused) {
  if (status == WGPURequestDeviceStatus_Success) *(WGPUDevice *)result = device;
  else gpu_report(0, WGPUErrorType_Unknown, message);
}
static void on_gpu_map(WGPUMapAsyncStatus status, WGPUStringView message, void *result, void *unused) {
  *(u32 *)result = status == WGPUMapAsyncStatus_Success;
}

static u32 gpu_request_adapter(void) {
  static WGPUInstance instance;
  if (!instance && !(instance = wgpuCreateInstance(0))) return 0;
  WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
  options.powerPreference = (WGPUPowerPreference)gpu_word();
  options.forceFallbackAdapter = gpu_word();
  WGPUAdapter adapter = 0;
  WGPURequestAdapterCallbackInfo done = {.mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_gpu_adapter, .userdata1 = &adapter};
  wgpuInstanceRequestAdapter(instance, &options, done);
  return GPU_NEW(Adapter, adapter);
}
static u32 gpu_request_device(void) {
  WGPUAdapter adapter = GPU_GET(Adapter);
  WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
  WGPUFeatureName features[GPU_FEATURE_COUNT];
  WGPULimits limits = WGPU_LIMITS_INIT;
  descriptor.label = gpu_text();
  /* A feature that is named twice is one. */
  for (u32 left = gpu_word(); left; left--) {
    WGPUFeatureName feature = gpu_features[gpu_word() % GPU_FEATURE_COUNT];
    size_t at = 0;
    while (at < descriptor.requiredFeatureCount && features[at] != feature) at++;
    features[at] = feature;
    if (at == descriptor.requiredFeatureCount) descriptor.requiredFeatureCount++;
  }
  descriptor.requiredFeatures = features;
  u32 count = gpu_word();
  if (count) descriptor.requiredLimits = &limits;
  while (count--) {
    u32 wanted = gpu_word(), number = 0;
    u64 value = gpu_size();
#define GPU_SET_LIMIT(NAME) if (wanted == number++) limits.NAME = value > (__typeof__(limits.NAME))-2 ? (__typeof__(limits.NAME))-2 : value;
    GPU_LIMITS(GPU_SET_LIMIT)
  }
  /* The device's number is the next one. */
  descriptor.uncapturedErrorCallbackInfo.callback = on_gpu_error;
  descriptor.uncapturedErrorCallbackInfo.userdata1 = (void *)(uintptr_t)gpu_count;
  WGPUDevice device = 0;
  WGPURequestDeviceCallbackInfo done = {.mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_gpu_device, .userdata1 = &device};
  wgpuAdapterRequestDevice(adapter, &descriptor, done);
  return GPU_NEW(Device, device);
}
static void gpu_adapter_info(void) {
  WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
  wgpuAdapterGetInfo(GPU_GET(Adapter), &info);
  gpu_put_text(&gpu_answer, info.vendor);
  gpu_put_text(&gpu_answer, info.architecture);
  gpu_put_text(&gpu_answer, info.device);
  gpu_put_text(&gpu_answer, info.description);
  gpu_put_word(&gpu_answer, info.adapterType == WGPUAdapterType_CPU);
  wgpuAdapterInfoFreeMembers(info);
}
static void gpu_abilities(void) {
  u32 is_device = gpu_word();
  WGPUAdapter adapter = is_device ? 0 : GPU_GET(Adapter);
  WGPUDevice device = is_device ? GPU_GET(Device) : 0;
  WGPULimits limits = WGPU_LIMITS_INIT;
  if (is_device) wgpuDeviceGetLimits(device, &limits);
  else wgpuAdapterGetLimits(adapter, &limits);
  for (u32 i = 0; i < GPU_FEATURE_COUNT; i++)
    gpu_put_word(&gpu_answer, is_device ? wgpuDeviceHasFeature(device, gpu_features[i]) != 0 : wgpuAdapterHasFeature(adapter, gpu_features[i]) != 0);
#define GPU_PUT_LIMIT(NAME) gpu_put_size(&gpu_answer, limits.NAME);
  GPU_LIMITS(GPU_PUT_LIMIT)
}
static u32 gpu_create_buffer(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUBufferDescriptor descriptor = {.label = gpu_text()};
  descriptor.size = gpu_size();
  descriptor.usage = gpu_word();
  descriptor.mappedAtCreation = gpu_word();
  return GPU_NEW(Buffer, wgpuDeviceCreateBuffer(device, &descriptor));
}
/* The library keeps what the program wrote until it submits something. */
static void gpu_flush(WGPUDevice device) {
  WGPUQueue queue = wgpuDeviceGetQueue(device);
  wgpuQueueSubmit(queue, 0, 0);
  wgpuQueueRelease(queue);
}
static u32 gpu_map(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUBuffer buffer = GPU_GET(Buffer);
  u32 mode = gpu_word(), mapped = 2;
  u64 offset = gpu_size(), size = gpu_size();
  WGPUBufferMapCallbackInfo done = {.mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_gpu_map, .userdata1 = &mapped};
  gpu_flush(device);
  wgpuBufferMapAsync(buffer, mode, offset, size, done);
  while (mapped == 2) wgpuDevicePoll(device, 1, 0);
  return mapped;
}
static u32 gpu_create_shader(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUShaderModuleDescriptor descriptor = {.label = gpu_text()};
  WGPUShaderSourceWGSL source = {.chain = {.sType = WGPUSType_ShaderSourceWGSL}, .code = gpu_text()};
  descriptor.nextInChain = &source.chain;
  return GPU_NEW(ShaderModule, wgpuDeviceCreateShaderModule(device, &descriptor));
}
static u32 gpu_create_group_layout(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUBindGroupLayoutDescriptor descriptor = {.label = gpu_text()};
  descriptor.entryCount = gpu_word();
  WGPUBindGroupLayoutEntry *entries = gpu_array(descriptor.entryCount, sizeof *entries);
  for (u32 i = 0; i < descriptor.entryCount; i++) {
    entries[i].binding = gpu_word();
    entries[i].visibility = gpu_word();
    entries[i].buffer.type = (WGPUBufferBindingType)gpu_word();
    entries[i].buffer.hasDynamicOffset = gpu_word();
    entries[i].buffer.minBindingSize = gpu_size();
  }
  descriptor.entries = entries;
  u32 result = GPU_NEW(BindGroupLayout, wgpuDeviceCreateBindGroupLayout(device, &descriptor));
  free(entries);
  return result;
}
static u32 gpu_create_pipeline_layout(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUPipelineLayoutDescriptor descriptor = {.label = gpu_text()};
  descriptor.bindGroupLayoutCount = gpu_word();
  WGPUBindGroupLayout *layouts = gpu_array(descriptor.bindGroupLayoutCount, sizeof *layouts);
  for (u32 i = 0; i < descriptor.bindGroupLayoutCount; i++) layouts[i] = gpu_optional(GPU_KIND_BindGroupLayout);
  descriptor.bindGroupLayouts = layouts;
  u32 result = GPU_NEW(PipelineLayout, wgpuDeviceCreatePipelineLayout(device, &descriptor));
  free(layouts);
  return result;
}
static u32 gpu_create_group(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUBindGroupDescriptor descriptor = {.label = gpu_text()};
  descriptor.layout = GPU_GET(BindGroupLayout);
  descriptor.entryCount = gpu_word();
  WGPUBindGroupEntry *entries = gpu_array(descriptor.entryCount, sizeof *entries);
  for (u32 i = 0; i < descriptor.entryCount; i++) {
    entries[i].binding = gpu_word();
    entries[i].buffer = GPU_GET(Buffer);
    entries[i].offset = gpu_size();
    entries[i].size = gpu_size();
  }
  descriptor.entries = entries;
  u32 result = GPU_NEW(BindGroup, wgpuDeviceCreateBindGroup(device, &descriptor));
  free(entries);
  return result;
}
static u32 gpu_create_pipeline(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
  descriptor.label = gpu_text();
  descriptor.layout = gpu_optional(GPU_KIND_PipelineLayout);
  descriptor.compute.module = GPU_GET(ShaderModule);
  u32 is_named = gpu_word();
  WGPUStringView name = gpu_text();
  if (is_named) descriptor.compute.entryPoint = name;
  u32 count = gpu_word();
  WGPUConstantEntry *constants = gpu_array(count, sizeof *constants);
  for (u32 i = 0; i < count; i++) {
    constants[i].key = gpu_text();
    memcpy(&constants[i].value, gpu_next(8), 8);
  }
  descriptor.compute.constantCount = count;
  descriptor.compute.constants = constants;
  u32 result = GPU_NEW(ComputePipeline, wgpuDeviceCreateComputePipeline(device, &descriptor));
  free(constants);
  return result;
}
static void gpu_set_group(void) {
  WGPUComputePassEncoder pass = GPU_GET(ComputePassEncoder);
  u32 index = gpu_word();
  WGPUBindGroup group = gpu_optional(GPU_KIND_BindGroup);
  u32 count = gpu_word();
  u32 *offsets = gpu_array(count, 4);
  memcpy(offsets, gpu_next((size_t)count * 4), (size_t)count * 4);
  wgpuComputePassEncoderSetBindGroup(pass, index, group, count, offsets);
  free(offsets);
}
static void gpu_submit(void) {
  WGPUDevice device = GPU_GET(Device);
  u32 count = gpu_word();
  WGPUCommandBuffer *commands = gpu_array(count, sizeof *commands);
  for (u32 i = 0; i < count; i++) commands[i] = gpu_take(GPU_KIND_CommandBuffer);
  WGPUQueue queue = wgpuDeviceGetQueue(device);
  wgpuQueueSubmit(queue, count, commands);
  for (u32 i = 0; i < count; i++) wgpuCommandBufferRelease(commands[i]);
  wgpuQueueRelease(queue);
  free(commands);
}
static void gpu_write(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUBuffer buffer = GPU_GET(Buffer);
  u64 offset = gpu_size();
  size_t length = gpu_request.length - gpu_request.at;
  WGPUQueue queue = wgpuDeviceGetQueue(device);
  wgpuQueueWriteBuffer(queue, buffer, offset, gpu_next(length), length);
  wgpuQueueRelease(queue);
}

static void gpu_wait(void) {
  WGPUDevice device = GPU_GET(Device);
  gpu_flush(device);
  wgpuDevicePoll(device, 1, 0);
}
static void gpu_read_mapped(void) {
  WGPUBuffer buffer = GPU_GET(Buffer);
  u64 offset = gpu_size(), size = gpu_size();
  const void *from = wgpuBufferGetConstMappedRange(buffer, offset, size);
  if (!from && size) trap("WebGPU does not give the mapped bytes of a buffer");
  gpu_put(&gpu_answer, from, size);
}
static void gpu_write_mapped(void) {
  WGPUBuffer buffer = GPU_GET(Buffer);
  u64 offset = gpu_size();
  size_t size = gpu_request.length - gpu_request.at;
  void *to = wgpuBufferGetMappedRange(buffer, offset, size);
  if (!to && size) trap("WebGPU does not take the mapped bytes of a buffer");
  if (size) memcpy(to, gpu_next(size), size);
}
static u32 gpu_group_layout(void) {
  WGPUComputePipeline pipeline = GPU_GET(ComputePipeline);
  return GPU_NEW(BindGroupLayout, wgpuComputePipelineGetBindGroupLayout(pipeline, gpu_word()));
}
static u32 gpu_create_encoder(void) {
  WGPUDevice device = GPU_GET(Device);
  WGPUCommandEncoderDescriptor descriptor = {.label = gpu_text()};
  return GPU_NEW(CommandEncoder, wgpuDeviceCreateCommandEncoder(device, &descriptor));
}
static void gpu_copy(void) {
  WGPUCommandEncoder encoder = GPU_GET(CommandEncoder);
  WGPUBuffer source = GPU_GET(Buffer);
  u64 from = gpu_size();
  WGPUBuffer target = GPU_GET(Buffer);
  u64 to = gpu_size();
  wgpuCommandEncoderCopyBufferToBuffer(encoder, source, from, target, to, gpu_size());
}
static void gpu_clear(void) {
  WGPUCommandEncoder encoder = GPU_GET(CommandEncoder);
  WGPUBuffer buffer = GPU_GET(Buffer);
  u64 offset = gpu_size();
  wgpuCommandEncoderClearBuffer(encoder, buffer, offset, gpu_size());
}
static u32 gpu_begin_pass(void) {
  WGPUCommandEncoder encoder = GPU_GET(CommandEncoder);
  WGPUComputePassDescriptor descriptor = {.label = gpu_text()};
  return GPU_NEW(ComputePassEncoder, wgpuCommandEncoderBeginComputePass(encoder, &descriptor));
}
static void gpu_set_pipeline(void) {
  WGPUComputePassEncoder pass = GPU_GET(ComputePassEncoder);
  wgpuComputePassEncoderSetPipeline(pass, GPU_GET(ComputePipeline));
}
static void gpu_dispatch(void) {
  WGPUComputePassEncoder pass = GPU_GET(ComputePassEncoder);
  u32 x = gpu_word(), y = gpu_word(), z = gpu_word();
  wgpuComputePassEncoderDispatchWorkgroups(pass, x, y, z);
}
static void gpu_dispatch_indirect(void) {
  WGPUComputePassEncoder pass = GPU_GET(ComputePassEncoder);
  WGPUBuffer buffer = GPU_GET(Buffer);
  wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass, buffer, gpu_size());
}
static void gpu_end_pass(void) {
  WGPUComputePassEncoder pass = gpu_take(GPU_KIND_ComputePassEncoder);
  wgpuComputePassEncoderEnd(pass);
  wgpuComputePassEncoderRelease(pass);
}
static u32 gpu_finish(void) {
  WGPUCommandEncoder encoder = gpu_take(GPU_KIND_CommandEncoder);
  WGPUCommandBufferDescriptor descriptor = {.label = gpu_text()};
  u32 result = GPU_NEW(CommandBuffer, wgpuCommandEncoderFinish(encoder, &descriptor));
  wgpuCommandEncoderRelease(encoder);
  return result;
}

static u32 gpu_perform(u32 operation) {
  switch (operation) {
    case GPU_requestAdapter: return gpu_request_adapter();
    case GPU_requestDevice: return gpu_request_device();
    case GPU_adapterInfo: gpu_adapter_info(); return 0;
    case GPU_abilities: gpu_abilities(); return 0;
    case GPU_destroyDevice: wgpuDeviceDestroy(GPU_GET(Device)); return 0;
    case GPU_createBuffer: return gpu_create_buffer();
    case GPU_mapBuffer: return gpu_map();
    case GPU_readMapped: gpu_read_mapped(); return 0;
    case GPU_writeMapped: gpu_write_mapped(); return 0;
    case GPU_unmapBuffer: wgpuBufferUnmap(GPU_GET(Buffer)); return 0;
    case GPU_destroyBuffer: wgpuBufferDestroy(GPU_GET(Buffer)); return 0;
    case GPU_createShaderModule: return gpu_create_shader();
    case GPU_createBindGroupLayout: return gpu_create_group_layout();
    case GPU_createPipelineLayout: return gpu_create_pipeline_layout();
    case GPU_createBindGroup: return gpu_create_group();
    case GPU_createComputePipeline: return gpu_create_pipeline();
    case GPU_getBindGroupLayout: return gpu_group_layout();
    case GPU_createCommandEncoder: return gpu_create_encoder();
    case GPU_copyBuffer: gpu_copy(); return 0;
    case GPU_clearBuffer: gpu_clear(); return 0;
    case GPU_beginComputePass: return gpu_begin_pass();
    case GPU_setPipeline: gpu_set_pipeline(); return 0;
    case GPU_setBindGroup: gpu_set_group(); return 0;
    case GPU_dispatch: gpu_dispatch(); return 0;
    case GPU_dispatchIndirect: gpu_dispatch_indirect(); return 0;
    case GPU_endPass: gpu_end_pass(); return 0;
    case GPU_finish: return gpu_finish();
    case GPU_submit: gpu_submit(); return 0;
    case GPU_writeBuffer: gpu_write(); return 0;
    case GPU_waitForQueue: gpu_wait(); return 0;
    default: trap("an unknown call of WebGPU");
  }
}

/* The next error into the answer, or 0. */
static u32 gpu_take_error(void) {
  if (gpu_errors.at == gpu_errors.length) return gpu_errors.at = gpu_errors.length = 0;
  const u8 *from = gpu_errors.data + gpu_errors.at;
  u32 length = 12 + load_u32(from + 8);
  gpu_errors.at += length;
  gpu_answer.at = gpu_answer.length = 0;
  gpu_put(&gpu_answer, from, length);
  return length;
}
u32 js2_webgpu(const memory *m, u32 operation, u32 address, u32 length) {
  u8 *bytes = wasi_at(m, address, length);
  if (operation == GPU_receive) {
    if (length > gpu_answer.length - gpu_answer.at) trap("a call of WebGPU answers less");
    memcpy(bytes, gpu_answer.data + gpu_answer.at, length);
    gpu_answer.at += length;
    return length;
  }
  if (operation == GPU_takeError) return gpu_take_error();
  gpu_put(&gpu_request, bytes, length);
  if (operation == GPU_more) return 0;
  gpu_answer.at = gpu_answer.length = 0;
  u32 result = gpu_perform(operation);
  gpu_request.at = gpu_request.length = 0;
  return result;
}
`}`;
