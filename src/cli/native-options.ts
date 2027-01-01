// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeOptions } from "../native/build-executable.js";

export type NativeSettings = Pick<NativeOptions, "cpu" | "webgpu" | "profile">;

/** The native program and the command beside a WASI library share these options. */
export function nativeSetting(
  current: NativeSettings,
  arg: string,
  next: () => string | undefined,
): NativeSettings | string {
  const [option, given] = arg.split(/=(.*)/s);
  if (option === "--native-profile-generate" || option === "--native-profile-use") {
    if (current.profile) return "choose one of --native-profile-generate and --native-profile-use";
    if (option === "--native-profile-generate")
      return given === undefined ? { ...current, profile: { kind: "generate" } } : `${option} takes no value`;
    const file = given ?? next();
    return file && !file.startsWith("-")
      ? { ...current, profile: { kind: "use", file } }
      : `${option} requires a merged LLVM profile`;
  }
  const value = given ?? next();
  const cpu = option === "--native-cpu";
  if (!value || value.startsWith("-")) {
    const wanted = cpu ? "the name of a processor, such as x86-64-v2" : "the folder of a release of wgpu-native";
    return `${option} requires ${wanted}`;
  }
  return { ...current, [cpu ? "cpu" : "webgpu"]: value };
}
