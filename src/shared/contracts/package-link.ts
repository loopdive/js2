// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10129) How a program gets its npm packages: `CompileOptions.packageLink`. `"whole-program"` compiles and optimizes
 * them with the program, `"static"` compiles each by itself, once, and joins the finished parts into one module.
 */
export const PACKAGE_LINKS = ["whole-program", "static"] as const;
export type PackageLink = (typeof PACKAGE_LINKS)[number];

export const isPackageLink = (value: string | undefined): value is PackageLink =>
  PACKAGE_LINKS.some((link) => link === value);
