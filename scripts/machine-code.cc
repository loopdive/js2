// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9677) Node has no function that stores the machine code of a WebAssembly module; V8 has, for the browser's cache.
#include <node.h>
#include <node_buffer.h>
#include <v8-wasm.h>

#include <string>

namespace {

// V8 reads both until the module is compiled.
std::string binary;
std::string code;

std::string BytesOf(v8::Local<v8::Value> view) {
  return std::string(node::Buffer::Data(view), node::Buffer::Length(view));
}

const uint8_t* Start(const std::string& bytes) { return reinterpret_cast<const uint8_t*>(bytes.data()); }

void Serialize(const v8::FunctionCallbackInfo<v8::Value>& args) {
  v8::OwnedBuffer made = args[0].As<v8::WasmModuleObject>()->GetCompiledModule().Serialize();
  v8::Local<v8::Object> result;
  if (node::Buffer::Copy(args.GetIsolate(), reinterpret_cast<const char*>(made.buffer.get()), made.size)
          .ToLocal(&result))
    args.GetReturnValue().Set(result);
}

void Answer(const v8::FunctionCallbackInfo<v8::Value>& args) {
  auto streaming = v8::WasmStreaming::Unpack(args.GetIsolate(), args.Data());
  const bool taken = streaming->SetCompiledModuleBytes(Start(code), code.size());
  streaming->OnBytesReceived(Start(binary), binary.size());
  streaming->Finish(taken);
}

void Offer(const v8::FunctionCallbackInfo<v8::Value>& args) {
  binary = BytesOf(args[0]);
  code = BytesOf(args[1]);
  args.GetIsolate()->SetWasmStreamingCallback(Answer);
}

}  // namespace

NODE_MODULE_INIT() {
  NODE_SET_METHOD(exports, "serialize", Serialize);
  NODE_SET_METHOD(exports, "offer", Offer);
}
