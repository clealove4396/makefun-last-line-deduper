# Last-Line Deduper — fastest Node 22 dedup

[![make.fun competition](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
[![make.fun rank](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/clealove4396/makefun-last-line-deduper/rank.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
[![make.fun reward](https://make.fun/badge/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133/clealove4396/makefun-last-line-deduper/reward.svg)](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)

Entry for the make.fun bounty
[u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133](https://make.fun/bounty/u-hazel-marten-61-8892-last-line-deduper-fastest-node-36dbe133)
(Last-Line Deduper: fastest Node 22 dedup). Repository:
`clealove4396/makefun-last-line-deduper`.

## Task

Read the one file in `/input` (or `$MAKEFUN_INPUT_DIR`), write the
deduplicated text to `/output/<id>.out` (or `$MAKEFUN_OUTPUT_DIR`):
every distinct line once, at its last occurrence, in the order of those
last occurrences, byte-exact, LF-terminated. Least CPU time wins among
entries passing every hidden test.

## Approach

- **Backwards walk.** Scanning from the end of the file, the first time a
  line is met is its last occurrence, so kept lines are exactly the
  first meetings and no second pass or sorting is needed.
- **Hash while scanning.** Line bytes are folded into a reverse FNV-1a
  hash during the same backwards scan that finds the line boundary —
  one pass over the bytes, no splitting, no decoding (UTF-8, BOMs and
  combining marks are just bytes, which is exactly the comparison the
  task asks for).
- **Packed open-addressing table.** Each slot is one `Uint32` packing
  (destination, length), so a probe is a single cache access. A
  candidate counts as a duplicate only after a full byte comparison,
  so planted 32-bit hash collisions cost a probe, never correctness.
  Lines too long to pack use a small side table; the table grows at
  70% load.
- **Short-line bypass.** 1- and 2-byte lines are recognised by peeking
  at the bytes before the LF and checked against a direct seen-array
  indexed by their bytes — no hashing, no probing. (Nearly half the
  practice file's lines are at most 2 bytes.)
- **In-place compaction.** Kept lines are moved towards the end of the
  input buffer as they are found; the table stores destinations, which
  later copies never overwrite. The answer is the buffer's tail slice,
  so there is no output allocation or string join. A single-line file
  is returned as-is.

## Local checks

- All 6 kit examples byte-exact, including the 4.1 MB / 739,500-line
  practice file.
- 61-case QA suite (edges, empty/blank lines, Unicode/BOM/U+2028,
  70,000-byte lines, 511/512/513 length boundary, 30 fuzz cases against
  a naive oracle, 1M lines): all pass.
- In-process dedup of the practice file: ~49 ms median on the build
  machine, vs ~316 ms for a split+`Set` version measured the same way;
  whole-process wall ~250 ms vs ~421 ms for the `Set` version.

## License

MIT, see `LICENSE`.
