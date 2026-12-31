#!/usr/bin/env bash
# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
# Keep these test peers separate from the interpreter under test.
set -euo pipefail
src=$(cd "$1" && pwd -P)
(cd "$src" && sha256sum --check --strict xpickle.sha256)
mkdir -p peers/bin
while read -r _ archive; do
  tree=${archive%.tar.xz}
  version=${tree#Python-}
  tar -xJf "$src/$archive" -C peers
  (
    cd "peers/$tree"
    CFLAGS="-O1 -g0" ./configure --without-ensurepip
    make -j3
  )
  exe=peers/bin/python${version%.*}
  ln -s "../$tree/python" "$exe"
  "$exe" -IB -c 'import _pickle, pickle, platform, sys; assert platform.python_version() == sys.argv[1]' "$version"
done < "$src/xpickle.sha256"
