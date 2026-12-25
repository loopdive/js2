;; Joins a function compiled by js2wasm to Shopify's Function Wasm API (version 2).
;;
;; It copies the input into the program's own values, calls the program's `run(input)` and writes out what that returns.
;; To the program it is what `src/runtime/value-bridge.ts` is in JavaScript: a value of the program is a number here,
;; its place in a table that the program keeps. `build.mjs` merges this module with the program.
;;
;; The names with an underscore are what Shopify's own tool (`shopify_function_trampoline`) puts in place of the public
;; ones. With them texts are read and written where they are, in the memory of Shopify's module.
(module
  (import "shopify_function_v2" "memory" (memory $provider 1))
  (import "shopify_function_v2" "_shopify_function_alloc" (func $alloc (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_input_get" (func $input (result i64)))
  (import "shopify_function_v2" "_shopify_function_input_get_val_len" (func $length_of (param i64) (result i32)))
  (import "shopify_function_v2" "_shopify_function_input_get_utf8_str_addr" (func $text_at (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_input_get_at_index" (func $element (param i64 i32) (result i64)))
  (import "shopify_function_v2" "_shopify_function_input_get_obj_key_at_index" (func $key (param i64 i32) (result i64)))
  (import "shopify_function_v2" "_shopify_function_output_new_bool" (func $write_bool (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_new_null" (func $write_null (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_new_i32" (func $write_i32 (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_new_f64" (func $write_f64 (param f64) (result i32)))
  ;; Takes a length; answers a status in the upper half and in the lower one where the bytes go.
  (import "shopify_function_v2" "_shopify_function_output_new_utf8_str" (func $write_text (param i32) (result i64)))
  (import "shopify_function_v2" "_shopify_function_output_new_object" (func $write_object (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_finish_object" (func $finish_object (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_new_array" (func $write_array (param i32) (result i32)))
  (import "shopify_function_v2" "_shopify_function_output_finish_array" (func $finish_array (result i32)))
  ;; Takes a length; the second word at the answer is where the bytes go, for a first text that fits.
  (import "shopify_function_v2" "_shopify_function_log_new_utf8_str" (func $log (param i32) (result i32)))

  (import "program" "__js2b_call_any_run" (func $run (param f64 f64) (result f64)))
  (import "program" "__js2b_take_threw" (func $take_threw (result f64)))
  (import "program" "__js2b_kind" (func $kind (param f64) (result f64)))
  (import "program" "__js2b_number" (func $number (param f64) (result f64)))
  (import "program" "__js2b_from_null" (func $new_null (result f64)))
  (import "program" "__js2b_from_boolean" (func $new_boolean (param f64) (result f64)))
  (import "program" "__js2b_from_number" (func $new_number (param f64) (result f64)))
  (import "program" "__js2b_text_start" (func $text_start (param f64)))
  (import "program" "__js2b_text_put" (func $text_put (param f64 f64)))
  (import "program" "__js2b_text_put_pack" (func $text_put_pack (param f64 f64)))
  (import "program" "__js2b_text_end" (func $text_end (result f64)))
  (import "program" "__js2b_text_open" (func $text_open (param f64) (result f64)))
  (import "program" "__js2b_text_unit" (func $text_unit (param f64) (result f64)))
  (import "program" "__js2b_array" (func $new_array (result f64)))
  (import "program" "__js2b_push" (func $push (param f64 f64)))
  (import "program" "__js2b_object" (func $new_object (result f64)))
  (import "program" "__js2b_set" (func $set (param f64 f64 f64)))
  (import "program" "__js2b_list" (func $list (param f64) (result f64)))
  (import "program" "__js2b_count" (func $count (param f64) (result f64)))
  (import "program" "__js2b_at" (func $at (param f64 f64) (result f64)))
  (import "program" "__js2b_keys" (func $keys (param f64) (result f64)))
  (import "program" "__js2b_get" (func $get (param f64 f64) (result f64)))

  ;; The keys seen so far, since the lines of a cart all have the same: 256 places of 16 bytes in the memory of Shopify's
  ;; module. A place holds where a key's bytes are, how many, and the key's number.
  (global $keys (mut i32) (i32.const 0))
  (global $KEYS_SIZE i32 (i32.const 4096))

  ;; A status of the API other than success ends the function.
  (func $check (param $status i32)
    (if (local.get $status) (then (unreachable))))

  ;; ---- Input ----

  (func $length (param $value i64) (result i32)
    (local $short i32)
    (local.set $short (i32.and (i32.wrap_i64 (i64.shr_u (local.get $value) (i64.const 32))) (i32.const 0x3fff)))
    (if (result i32) (i32.eq (local.get $short) (i32.const 0x3fff))
      (then (call $length_of (local.get $value)))
      (else (local.get $short))))

  ;; How many UTF-16 code units the UTF-8 from `at` to `end` makes: one for each character, two outside the first plane.
  (func $units_in (param $at i32) (param $end i32) (result i32)
    (local $count i32) (local $byte i32)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $at) (local.get $end)))
        (local.set $byte (i32.load8_u (local.get $at)))
        (local.set $count
          (i32.add
            (local.get $count)
            (i32.add
              (i32.ne (i32.and (local.get $byte) (i32.const 0xc0)) (i32.const 0x80))
              (i32.ge_u (local.get $byte) (i32.const 0xf0)))))
        (local.set $at (i32.add (local.get $at) (i32.const 1)))
        (br $next)))
    (local.get $count))

  ;; Shopify hands over valid UTF-8 only.
  (func $read_string (param $value i64) (result f64)
    (local $at i32) (local $end i32) (local $index i32) (local $code i32) (local $more i32) (local $low i32)
    (local $pack i64) (local $packed i32)
    (local.set $at (call $text_at (i32.wrap_i64 (local.get $value))))
    (local.set $end (i32.add (local.get $at) (call $length (local.get $value))))
    (call $text_start (f64.convert_i32_u (call $units_in (local.get $at) (local.get $end))))
    (block $done
      (loop $next
        (br_if $done (i32.and (i32.ge_u (local.get $at) (local.get $end)) (i32.eqz (local.get $low))))
        (if (local.get $low)
          (then
            (local.set $code (local.get $low))
            (local.set $low (i32.const 0)))
          (else
            (local.set $code (i32.load8_u (local.get $at)))
            (local.set $at (i32.add (local.get $at) (i32.const 1)))
            (if (i32.ge_u (local.get $code) (i32.const 0x80))
              (then
                (local.set $more
                  (i32.add
                    (i32.const 1)
                    (i32.add
                      (i32.ge_u (local.get $code) (i32.const 0xe0))
                      (i32.ge_u (local.get $code) (i32.const 0xf0)))))
                (local.set $code (i32.and (local.get $code) (i32.shr_u (i32.const 0x3f) (local.get $more))))
                (loop $continuation
                  (local.set $code
                    (i32.or
                      (i32.shl (local.get $code) (i32.const 6))
                      (i32.and (i32.load8_u (local.get $at)) (i32.const 0x3f))))
                  (local.set $at (i32.add (local.get $at) (i32.const 1)))
                  (br_if $continuation (local.tee $more (i32.sub (local.get $more) (i32.const 1)))))
                (if (i32.ge_u (local.get $code) (i32.const 0x10000))
                  (then
                    (local.set $code (i32.sub (local.get $code) (i32.const 0x10000)))
                    (local.set $low (i32.or (i32.const 0xdc00) (i32.and (local.get $code) (i32.const 0x3ff))))
                    (local.set $code
                      (i32.or (i32.const 0xd800) (i32.shr_u (local.get $code) (i32.const 10))))))))))
        ;; Three units go into the program with one call.
        (local.set $pack
          (i64.or
            (local.get $pack)
            (i64.shl
              (i64.extend_i32_u (local.get $code))
              (i64.extend_i32_u (i32.shl (local.get $packed) (i32.const 4))))))
        (local.set $packed (i32.add (local.get $packed) (i32.const 1)))
        (if (i32.eq (local.get $packed) (i32.const 3))
          (then
            (call $text_put_pack (f64.convert_i32_u (local.get $index)) (f64.convert_i64_u (local.get $pack)))
            (local.set $index (i32.add (local.get $index) (i32.const 3)))
            (local.set $pack (i64.const 0))
            (local.set $packed (i32.const 0))))
        (br $next)))
    (block $done
      (loop $next
        (br_if $done (i32.eqz (local.get $packed)))
        (call $text_put
          (f64.convert_i32_u (local.get $index))
          (f64.convert_i64_u (i64.and (local.get $pack) (i64.const 0xffff))))
        (local.set $index (i32.add (local.get $index) (i32.const 1)))
        (local.set $pack (i64.shr_u (local.get $pack) (i64.const 16)))
        (local.set $packed (i32.sub (local.get $packed) (i32.const 1)))
        (br $next)))
    (call $text_end))

  (func $same_bytes (param $a i32) (param $b i32) (param $length i32) (result i32)
    (loop $next
      (if (i32.eqz (local.get $length)) (then (return (i32.const 1))))
      (local.set $length (i32.sub (local.get $length) (i32.const 1)))
      (br_if $next
        (i32.eq
          (i32.load8_u (i32.add (local.get $a) (local.get $length)))
          (i32.load8_u (i32.add (local.get $b) (local.get $length))))))
    (i32.const 0))

  ;; The number of a key. A key that shares its place with another one is made again.
  (func $read_key (param $value i64) (result f64)
    (local $at i32) (local $length i32) (local $place i32)
    (local.set $length (call $length (local.get $value)))
    (if (i32.eqz (local.get $length)) (then (return (call $read_string (local.get $value)))))
    (local.set $at (call $text_at (i32.wrap_i64 (local.get $value))))
    (local.set $place
      (i32.add
        (global.get $keys)
        (i32.shl
          (i32.and
            (i32.add
              (i32.mul (local.get $length) (i32.const 31))
              (i32.add
                (i32.mul (i32.load8_u (local.get $at)) (i32.const 7))
                (i32.load8_u (i32.sub (i32.add (local.get $at) (local.get $length)) (i32.const 1)))))
            (i32.const 255))
          (i32.const 4))))
    (if (i32.eq (i32.load offset=4 (local.get $place)) (local.get $length))
      (then
        (if (call $same_bytes (i32.load (local.get $place)) (local.get $at) (local.get $length))
          (then (return (f64.load offset=8 (local.get $place)))))))
    (i32.store (local.get $place) (local.get $at))
    (i32.store offset=4 (local.get $place) (local.get $length))
    (f64.store offset=8 (local.get $place) (call $read_string (local.get $value)))
    (f64.load offset=8 (local.get $place)))

  (func $read_array (param $value i64) (result f64)
    (local $array f64) (local $index i32) (local $length i32)
    (local.set $array (call $new_array))
    (local.set $length (call $length (local.get $value)))
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $index) (local.get $length)))
        (call $push (local.get $array) (call $read (call $element (local.get $value) (local.get $index))))
        (local.set $index (i32.add (local.get $index) (i32.const 1)))
        (br $next)))
    (local.get $array))

  (func $read_object (param $value i64) (result f64)
    (local $object f64) (local $index i32) (local $length i32)
    (local.set $object (call $new_object))
    (local.set $length (call $length (local.get $value)))
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $index) (local.get $length)))
        (call $set
          (local.get $object)
          (call $read_key (call $key (local.get $value) (local.get $index)))
          (call $read (call $element (local.get $value) (local.get $index))))
        (local.set $index (i32.add (local.get $index) (i32.const 1)))
        (br $next)))
    (local.get $object))

  ;; A value of the input is a double, or a NaN with a tag, a length and a place in it.
  (func $read (param $value i64) (result f64)
    (if (i64.ne (i64.and (local.get $value) (i64.const 0x7ffc000000000000)) (i64.const 0x7ffc000000000000))
      (then (return (call $new_number (f64.reinterpret_i64 (local.get $value))))))
    (block $array (block $object (block $string (block $boolean (block $null (block $other
      (br_table $null $boolean $other $string $object $array $other
        (i32.and (i32.wrap_i64 (i64.shr_u (local.get $value) (i64.const 46))) (i32.const 15))))
      (unreachable))
      (return (call $new_null)))
      (return (call $new_boolean (f64.convert_i32_u (i32.wrap_i64 (local.get $value))))))
      (return (call $read_string (local.get $value))))
      (return (call $read_object (local.get $value))))
    (call $read_array (local.get $value)))

  ;; ---- Output ----

  ;; The character at `index` of the text that is open. A lone half of a surrogate pair is U+FFFD.
  (func $character (param $index i32) (param $count i32) (result i32)
    (local $code i32) (local $low i32)
    (local.set $code (call $unit (local.get $index)))
    (if (i32.ne (i32.and (local.get $code) (i32.const 0xf800)) (i32.const 0xd800))
      (then (return (local.get $code))))
    (local.set $index (i32.add (local.get $index) (i32.const 1)))
    (if (i32.and (i32.lt_u (local.get $code) (i32.const 0xdc00)) (i32.lt_u (local.get $index) (local.get $count)))
      (then (local.set $low (call $unit (local.get $index)))))
    (if (result i32) (i32.eq (i32.and (local.get $low) (i32.const 0xfc00)) (i32.const 0xdc00))
      (then
        (i32.add
          (i32.const 0x10000)
          (i32.or
            (i32.shl (i32.and (local.get $code) (i32.const 0x3ff)) (i32.const 10))
            (i32.and (local.get $low) (i32.const 0x3ff)))))
      (else (i32.const 0xfffd))))

  (func $unit (param $index i32) (result i32)
    (i32.trunc_f64_u (call $text_unit (f64.convert_i32_u (local.get $index)))))

  ;; How many bytes `code` takes.
  (func $bytes_of (param $code i32) (result i32)
    (i32.add
      (i32.add (i32.const 1) (i32.ge_u (local.get $code) (i32.const 0x80)))
      (i32.add (i32.ge_u (local.get $code) (i32.const 0x800)) (i32.ge_u (local.get $code) (i32.const 0x10000)))))

  ;; How many bytes the open text of `count` units takes.
  (func $bytes_in (param $count i32) (result i32)
    (local $index i32) (local $code i32) (local $length i32)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $index) (local.get $count)))
        (local.set $code (call $character (local.get $index) (local.get $count)))
        (local.set $length (i32.add (local.get $length) (call $bytes_of (local.get $code))))
        (local.set $index
          (i32.add (local.get $index) (i32.add (i32.const 1) (i32.ge_u (local.get $code) (i32.const 0x10000)))))
        (br $next)))
    (local.get $length))

  ;; Puts the open text of `count` units at `to`, up to `end`.
  (func $encode (param $count i32) (param $to i32) (param $end i32)
    (local $index i32) (local $code i32) (local $size i32) (local $rest i32)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $index) (local.get $count)))
        (local.set $code (call $character (local.get $index) (local.get $count)))
        (local.set $size (call $bytes_of (local.get $code)))
        (br_if $done (i32.gt_u (i32.add (local.get $to) (local.get $size)) (local.get $end)))
        (local.set $index
          (i32.add (local.get $index) (i32.add (i32.const 1) (i32.ge_u (local.get $code) (i32.const 0x10000)))))
        (if (i32.eq (local.get $size) (i32.const 1))
          (then (i32.store8 (local.get $to) (local.get $code)))
          (else
            ;; From the last byte to the first, which also says how many there are.
            (local.set $rest (i32.sub (local.get $size) (i32.const 1)))
            (loop $byte
              (i32.store8
                (i32.add (local.get $to) (local.get $rest))
                (i32.or (i32.const 0x80) (i32.and (local.get $code) (i32.const 0x3f))))
              (local.set $code (i32.shr_u (local.get $code) (i32.const 6)))
              (br_if $byte (local.tee $rest (i32.sub (local.get $rest) (i32.const 1)))))
            (i32.store8
              (local.get $to)
              (i32.or (i32.shr_s (i32.const 0xffffff80) (i32.sub (local.get $size) (i32.const 1))) (local.get $code)))))
        (local.set $to (i32.add (local.get $to) (local.get $size)))
        (br $next))))

  (func $write_string (param $value f64)
    (local $count i32) (local $length i32) (local $place i64) (local $to i32)
    (local.set $count (i32.trunc_f64_u (call $text_open (local.get $value))))
    (local.set $length (call $bytes_in (local.get $count)))
    (local.set $place (call $write_text (local.get $length)))
    (call $check (i32.wrap_i64 (i64.shr_u (local.get $place) (i64.const 32))))
    (local.set $to (i32.wrap_i64 (local.get $place)))
    (call $encode (local.get $count) (local.get $to) (i32.add (local.get $to) (local.get $length))))

  ;; Shopify keeps 1,000 bytes; more of them would not lie in one piece.
  (func $log_error (param $error f64)
    (local $count i32) (local $length i32) (local $to i32)
    (local.set $count (i32.trunc_f64_u (call $text_open (local.get $error))))
    (local.set $length (call $bytes_in (local.get $count)))
    (if (i32.gt_u (local.get $length) (i32.const 1000)) (then (local.set $length (i32.const 1000))))
    (local.set $to (i32.load offset=4 (call $log (local.get $length))))
    (call $encode (local.get $count) (local.get $to) (i32.add (local.get $to) (local.get $length))))

  ;; `list` is an array of the program: what `$count` and `$at` read.
  (func $write_elements (param $list f64)
    (local $index f64) (local $count f64)
    (local.set $count (call $count (local.get $list)))
    (call $check (call $write_array (i32.trunc_f64_u (local.get $count))))
    (block $done
      (loop $next
        (br_if $done (f64.ge (local.get $index) (local.get $count)))
        (call $write (call $at (local.get $list) (local.get $index)))
        (local.set $index (f64.add (local.get $index) (f64.const 1)))
        (br $next)))
    (call $check (call $finish_array)))

  ;; Like `JSON.stringify`, without the properties that are undefined; the API wants their number first.
  (func $write_properties (param $object f64)
    (local $keys f64) (local $index f64) (local $count f64) (local $defined i32) (local $key f64) (local $value f64)
    (local.set $keys (call $keys (local.get $object)))
    (local.set $count (call $count (local.get $keys)))
    (block $counted
      (loop $next
        (br_if $counted (f64.ge (local.get $index) (local.get $count)))
        (local.set $value (call $get (local.get $object) (call $at (local.get $keys) (local.get $index))))
        (local.set $defined (i32.add (local.get $defined) (f64.ne (call $kind (local.get $value)) (f64.const 0))))
        (local.set $index (f64.add (local.get $index) (f64.const 1)))
        (br $next)))
    (call $check (call $write_object (local.get $defined)))
    (local.set $index (f64.const 0))
    (block $done
      (loop $next
        (br_if $done (f64.ge (local.get $index) (local.get $count)))
        (local.set $key (call $at (local.get $keys) (local.get $index)))
        (local.set $value (call $get (local.get $object) (local.get $key)))
        (if (f64.ne (call $kind (local.get $value)) (f64.const 0))
          (then
            (call $write_string (local.get $key))
            (call $write (local.get $value))))
        (local.set $index (f64.add (local.get $index) (f64.const 1)))
        (br $next)))
    (call $check (call $finish_object)))

  (func $write_number (param $number f64)
    (local $whole i32)
    (local.set $whole (i32.trunc_sat_f64_s (local.get $number)))
    (call $check
      (if (result i32) (f64.eq (f64.convert_i32_s (local.get $whole)) (local.get $number))
        (then (call $write_i32 (local.get $whole)))
        (else (call $write_f64 (local.get $number))))))

  ;; The kinds are `VALUE_KIND` in `src/shared/contracts/value-bridge-abi.ts`.
  (func $write (param $value f64)
    (block $object (block $array (block $string (block $number (block $boolean (block $null (block $other
      (br_table $null $null $boolean $number $string $other $other $other $array $object $other
        (i32.trunc_f64_u (call $kind (local.get $value)))))
      (unreachable))
      (call $check (call $write_null)) (return))
      (call $check (call $write_bool (i32.trunc_f64_u (call $number (local.get $value))))) (return))
      (call $write_number (call $number (local.get $value))) (return))
      (call $write_string (local.get $value)) (return))
      (call $write_elements (call $list (local.get $value))) (return))
    (call $write_properties (local.get $value)))

  (func (export "run")
    (local $result f64)
    (global.set $keys (call $alloc (global.get $KEYS_SIZE)))
    (memory.fill (global.get $keys) (i32.const 0) (global.get $KEYS_SIZE))
    (local.set $result (call $run (f64.const 1) (call $read (call $input))))
    (if (f64.ne (call $take_threw) (f64.const 0))
      (then
        (call $log_error (local.get $result))
        (unreachable)))
    (call $write (local.get $result))))
