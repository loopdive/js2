// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { vi } from "vitest";
import type { TranslatedModule } from "../../src/native/module-to-llvm.js";
import * as units from "../../src/native/program-units.js";

const { programFiles } = units;

/** The LLVM files of a program that is too long for one. */
export const splitProgram = (module: TranslatedModule) => programFiles(module, "whole", undefined, undefined, 1);

/** Every native build takes its program for too long until the mock is restored. */
export const splitNativeBuilds = () => vi.spyOn(units, "programFiles").mockImplementation(splitProgram);
