#!/usr/bin/env bash
# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
# Run the official native suite with a private X server. No host files are mounted.
set -euo pipefail

if (( $# < 3 )); then
  echo "usage: linux.sh CPYTHON_ARCHIVE NEW_REPORT_DIR [native-suite.py flags] --all|--modules ..." >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd -P)
mkdir "$2"
report=$(cd "$2" && pwd -P)
context=$(mktemp -d)
container=
cleanup() {
  if [[ -n $container ]]; then docker rm "$container" >/dev/null; fi
  rm -rf -- "$context"
}
trap cleanup EXIT

# Keep the entire checkout, host dependencies and user configuration out of the image.
cp "$1" "$context/cpython.tgz"
mkdir "$context/fixtures" "$context/toolkit" "$context/xpickle"
if [[ -n ${CPYTHON_XPICKLE_DIST:-} ]]; then
  manifest="$root/scripts/cpython-native64/xpickle.sha256"
  cp "$manifest" "$context/xpickle/"
  while read -r _ archive; do
    cp "$CPYTHON_XPICKLE_DIST/$archive" "$context/xpickle/"
  done < "$manifest"
fi
if [[ -n ${TCLTK_DIST:-} ]]; then
  for pkg in tcl tk; do cp "$TCLTK_DIST/${pkg}9.0.3-src.tar.gz" "$context/toolkit/$pkg.tar.gz"; done
fi
if [[ -n ${PYTHON_TESTDATA:-} ]]; then cp "$PYTHON_TESTDATA" "$context/fixtures/testdata.tar.gz"; fi
if [[ -n ${CPYTHON_TEST_WHEELS:-} ]]; then
  requirements="$root/scripts/cpython-native64/test-requirements.txt"
  cp "$requirements" "$context/fixtures/"
  while read -r spec _; do
    [[ $spec == *==* ]] || continue
    cp "$CPYTHON_TEST_WHEELS/${spec/==/-}"-*-none-any.whl "$context/fixtures/"
  done < "$requirements"
fi
shift 2
cd "$root"
cp scripts/cpython-native64/linux.Dockerfile "$context/Dockerfile"
cp scripts/cpython-native64/build-{runtime,xpickle}.sh scripts/cpython-testdata.mjs "$context/"
cp tests/dogfood/cpython/{native-suite,test_native_suite,native64}.py "$context/"
pnpm exec esbuild scripts/cpython-native64/build.mjs --platform=node --format=esm \
  --bundle --outfile="$context/build.mjs"
variant=${CPYTHON_VARIANT:-standard}
docker build --platform linux/arm64 --build-arg "CPYTHON_VARIANT=$variant" \
  --build-arg "CPYTHON_DECIMAL=${CPYTHON_DECIMAL-standard}" \
  --build-arg "CPYTHON_STATISTICS=${CPYTHON_STATISTICS-c}" \
  --iidfile "$report/image-id" "$context"

options=(--platform linux/arm64 --pull=never --init --network=none --cap-drop=ALL
  --security-opt no-new-privileges --cpus=3 --memory="${CPYTHON_CONTAINER_MEMORY:-12g}")
# CPython's own Programs/_testembed needs the shared debug runtime too.
if [[ $variant == debug ]]; then options+=(--env LD_LIBRARY_PATH=/home/node/build); fi
if [[ -n ${CPYTHON_TEST_TZ:-} ]]; then options+=(--env "TZ=$CPYTHON_TEST_TZ"); fi
container=$(docker create "${options[@]}" "$(cat "$report/image-id")" "$@")
# Preserve incomplete reports too. A successful regrtest may contain skips.
status=0
docker start -a "$container" 2>&1 | tee "$report/run.log" || status=$?
docker cp "$container:/home/node/results" "$report/"
test -s "$report/results/summary.json"
exit "$status"
