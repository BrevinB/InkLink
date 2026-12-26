;; ORB descriptor matching for cv-worker.js: a brute-force 2-nearest-neighbour Hamming search with
;; Lowe's ratio test. Same result as OpenCV's BFMatcher.knnMatch(k=2) + ratio filter, but the
;; opencv.js build has neither SIMD nor popcount, so a whole-catalog scan there takes seconds.
;; Rebuild with `npm run build:orb-wasm`.
(module
  (memory (export "memory") 1)
  ;; match(q, qRows, t, tRows, out): finds query rows whose best < 0.75 * secondBest among train
  ;; rows, writes a (queryRow, trainRow) u16 pair to `out` for each, and returns how many there were.
  ;; Descriptors are 32 bytes each, tightly packed.
  (func (export "match") (param $q i32) (param $qn i32) (param $t i32) (param $tn i32) (param $out i32) (result i32)
    (local $qi i32) (local $bestAt i32) (local $qEnd i32) (local $tEnd i32) (local $p i32) (local $count i32)
    (local $best i32) (local $second i32) (local $d i32)
    (local $a v128) (local $b v128) (local $v v128)
    (if (i32.lt_u (local.get $tn) (i32.const 2)) (then (return (i32.const 0))))
    (local.set $qEnd (i32.add (local.get $q) (i32.shl (local.get $qn) (i32.const 5))))
    (local.set $tEnd (i32.add (local.get $t) (i32.shl (local.get $tn) (i32.const 5))))
    (block $done
      (loop $query
        (br_if $done (i32.ge_u (local.get $q) (local.get $qEnd)))
        (local.set $a (v128.load (local.get $q)))
        (local.set $b (v128.load offset=16 (local.get $q)))
        (local.set $best (i32.const 1000))
        (local.set $second (i32.const 1000))
        (local.set $p (local.get $t))
        (loop $train
          ;; popcount(q xor t): bytes -> eight u16 lanes -> four u16 lanes -> one sum
          (local.set $v
            (i16x8.extadd_pairwise_i8x16_u
              (i8x16.add
                (i8x16.popcnt (v128.xor (local.get $a) (v128.load (local.get $p))))
                (i8x16.popcnt (v128.xor (local.get $b) (v128.load offset=16 (local.get $p)))))))
          (local.set $d
            (i32.wrap_i64
              (i64.shr_u
                (i64.mul
                  (i64.add (i64x2.extract_lane 0 (local.get $v)) (i64x2.extract_lane 1 (local.get $v)))
                  (i64.const 0x0001000100010001))
                (i64.const 48))))
          (if (i32.lt_u (local.get $d) (local.get $second))
            (then
              (if (i32.lt_u (local.get $d) (local.get $best))
                (then
                  (local.set $second (local.get $best))
                  (local.set $best (local.get $d))
                  (local.set $bestAt (local.get $p)))
                (else (local.set $second (local.get $d))))))
          (local.set $p (i32.add (local.get $p) (i32.const 32)))
          (br_if $train (i32.lt_u (local.get $p) (local.get $tEnd))))
        ;; best < 0.75 * second, in integers
        (if (i32.lt_u (i32.shl (local.get $best) (i32.const 2)) (i32.mul (local.get $second) (i32.const 3)))
          (then
            (i32.store16 (local.get $out) (local.get $qi))
            (i32.store16 offset=2 (local.get $out)
              (i32.shr_u (i32.sub (local.get $bestAt) (local.get $t)) (i32.const 5)))
            (local.set $out (i32.add (local.get $out) (i32.const 4)))
            (local.set $count (i32.add (local.get $count) (i32.const 1)))))
        (local.set $q (i32.add (local.get $q) (i32.const 32)))
        (local.set $qi (i32.add (local.get $qi) (i32.const 1)))
        (br $query)))
    (local.get $count))
)
