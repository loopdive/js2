# Sourced by build.sh. Use CPython's release-specific source list for both thread modes.
test_module() {
  local name=$1 file files=()
  local includes=(-I"$source/Include" -I"$source/Include/internal" -I"$build"
                  "-fmacro-prefix-map=$source/=" -I"$source/Modules")
  while read -r file; do files+=("$source/Modules/$file"); done < <(
    awk -v name="$name" '$1 ~ ("@" name "$") { for (i=2; i<=NF; i++) if ($i ~ /\.c$/) print $i }' "$source/Modules/Setup.stdlib.in"
  )
  if [[ ${#files[@]} == 0 ]]; then echo "Missing CPython sources for $name" >&2; exit 1; fi
  if $threads; then includes=(--threads "${includes[@]}"); fi
  if [[ $name == _ctypes_test ]]; then
    bash "$here/ctypes-library.sh" "$work" "$out/$name.so" "${includes[@]}" "${files[@]}"
  else
    bash "$here/compiler.sh" "$work" clang "${includes[@]}" -shared "${files[@]}" -o "$out/$name.so"
  fi
}
while read -r module; do test_module "$module"; done < "$here/test-modules.txt"
