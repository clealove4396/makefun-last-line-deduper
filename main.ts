// Last-Line Deduper: keep each distinct line's last occurrence, in order.
//
// Strategy (byte-exact, no decoding, so UTF-8, BOMs and combining marks
// are all just bytes):
//   - Walk the file backwards line by line. The first time a line is met
//     from the end is its last occurrence, so kept lines are exactly the
//     first meetings; everything met again is a duplicate to drop.
//   - While scanning a line's bytes backwards, fold them into a reverse
//     FNV-1a hash. An open-addressing table maps hash -> kept line; a
//     candidate is only a duplicate after a full byte comparison, so
//     hash collisions (including the planted 32-bit ones) cost a probe,
//     never correctness.
//   - The table packs (destination, length) into one Uint32 slot, so a
//     probe is a single cache access. Lines too long to pack go to a
//     small side table. 1- and 2-byte lines bypass hashing entirely:
//     a direct seen-array indexed by their bytes.
//   - Kept lines are compacted in place towards the end of the buffer
//     (destination is never before the source, and the table stores the
//     destination, which later copies never overwrite). The answer is
//     the tail slice of the input buffer: no output allocation, no join.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const SEED = 0x811c9dc5 | 0;

function dedup(buf: Buffer): Buffer {
  const n = buf.length;
  if (n === 0) return buf;
  // Single line: it is its own answer. indexOf stops at the first LF,
  // which is near the start of any multi-line file, so this is cheap.
  if (buf.indexOf(10) === n - 1) return buf;

  // Pack destination+length into one Uint32: 9 length bits while the
  // file is under ~8 MB (destination fits the remaining 23 bits),
  // otherwise 6 length bits (destination up to 64 MiB).
  const SHIFT = n < 8380000 ? 9 : 6;
  const LMASK = (1 << SHIFT) - 1;

  let cap = 1024;
  while (cap < n / 6) cap <<= 1;
  let mask = cap - 1;
  let growAt = cap * 0.7;
  let tab = new Uint32Array(cap);
  let used = 0;

  // Side table for lines longer than LMASK bytes.
  let scap = 4096;
  let smask = scap - 1;
  let sgrowAt = scap * 0.7;
  let sused = 0;
  let sstarts = new Int32Array(scap);
  let slens = new Int32Array(scap);

  // Seen flags for 1-byte lines (index = byte) and 2-byte lines
  // (index = 256 + first*256 + second).
  const seen2 = new Uint8Array(65792);
  let seenEmpty = 0;

  let dest = n; // kept bytes live in buf[dest..n)
  let end = n - 1; // index of the current line's LF
  let h = SEED;
  let i = end - 1;

  for (;;) {
    // Empty line (the brief promises none, but stay correct anyway).
    if (end === 0 || buf[end - 1] === 10) {
      if (!seenEmpty) {
        seenEmpty = 1;
        dest -= 1;
        buf[dest] = 10;
      }
      end -= 1;
      if (end < 0) break;
      i = end - 1;
      h = SEED;
      continue;
    }
    // 1-byte line: previous LF (or file start) two bytes back.
    if (end === 1 || buf[end - 2] === 10) {
      const dk = buf[end - 1];
      if (!seen2[dk]) {
        seen2[dk] = 1;
        dest -= 2;
        if (dest !== end - 1) {
          buf[dest] = dk;
          buf[dest + 1] = 10;
        }
      }
      end -= 2;
      if (end < 0) break;
      i = end - 1;
      h = SEED;
      continue;
    }
    // 2-byte line.
    if (end === 2 || buf[end - 3] === 10) {
      const dk = 256 + ((buf[end - 2] << 8) | buf[end - 1]);
      if (!seen2[dk]) {
        seen2[dk] = 1;
        dest -= 3;
        if (dest !== end - 2) {
          buf[dest] = buf[end - 2];
          buf[dest + 1] = buf[end - 1];
          buf[dest + 2] = 10;
        }
      }
      end -= 3;
      if (end < 0) break;
      i = end - 1;
      h = SEED;
      continue;
    }

    // General line: scan backwards to the previous LF, hashing bytes.
    while (i >= 0) {
      const c = buf[i];
      if (c === 10) break;
      h = Math.imul(h ^ c, 0x01000193);
      i--;
    }
    const start = i + 1;
    const len = end - start;
    let hh = Math.imul((h ^ len) ^ ((h ^ len) >>> 13), 0x85ebca6b);
    hh ^= hh >>> 13;
    let idx = hh & mask;

    if (len <= LMASK) {
      for (;;) {
        const e = tab[idx];
        if (e === 0) {
          dest -= len + 1;
          tab[idx] = ((dest << SHIFT) | len) + 1;
          used++;
          if (dest !== start) {
            if (len < 16) {
              for (let k = len; k >= 0; k--) buf[dest + k] = buf[start + k];
            } else {
              buf.copyWithin(dest, start, end + 1);
            }
          }
          break;
        }
        const p = e - 1;
        if ((p & LMASK) === len) {
          const s = p >>> SHIFT;
          let eq = true;
          for (let k = 0; k < len; k++) {
            if (buf[s + k] !== buf[start + k]) { eq = false; break; }
          }
          if (eq) break;
        }
        idx = (idx + 1) & mask;
      }
    } else {
      let sidx = idx & smask;
      for (;;) {
        const s1 = sstarts[sidx];
        if (s1 === 0) {
          dest -= len + 1;
          sstarts[sidx] = dest + 1;
          slens[sidx] = len;
          sused++;
          if (dest !== start) buf.copyWithin(dest, start, end + 1);
          break;
        }
        if (slens[sidx] === len) {
          const s = s1 - 1;
          let eq = true;
          for (let k = 0; k < len; k++) {
            if (buf[s + k] !== buf[start + k]) { eq = false; break; }
          }
          if (eq) break;
        }
        sidx = (sidx + 1) & smask;
      }
      if (sused > sgrowAt) {
        const os = sstarts;
        const ol = slens;
        const oc = scap;
        scap <<= 1;
        smask = scap - 1;
        sgrowAt = scap * 0.7;
        sstarts = new Int32Array(scap);
        slens = new Int32Array(scap);
        for (let q = 0; q < oc; q++) {
          const s1 = os[q];
          if (!s1) continue;
          const s = s1 - 1;
          const l2 = ol[q];
          let h2 = SEED;
          for (let k = s + l2 - 1; k >= s; k--) {
            h2 = Math.imul(h2 ^ buf[k], 0x01000193);
          }
          let j = Math.imul((h2 ^ l2) ^ ((h2 ^ l2) >>> 13), 0x85ebca6b);
          j ^= j >>> 13;
          j &= smask;
          while (sstarts[j]) j = (j + 1) & smask;
          sstarts[j] = s1;
          slens[j] = l2;
        }
      }
    }

    if (i < 0) break;
    end = i;
    i = end - 1;
    h = SEED;

    if (used > growAt) {
      const ot = tab;
      const oc = cap;
      cap <<= 1;
      mask = cap - 1;
      growAt = cap * 0.7;
      tab = new Uint32Array(cap);
      for (let q = 0; q < oc; q++) {
        const e = ot[q];
        if (!e) continue;
        const p = e - 1;
        const s = p >>> SHIFT;
        const l2 = p & LMASK;
        let h2 = SEED;
        for (let k = s + l2 - 1; k >= s; k--) {
          h2 = Math.imul(h2 ^ buf[k], 0x01000193);
        }
        let j = Math.imul((h2 ^ l2) ^ ((h2 ^ l2) >>> 13), 0x85ebca6b);
        j ^= j >>> 13;
        j &= mask;
        while (tab[j]) j = (j + 1) & mask;
        tab[j] = e;
      }
    }
  }

  return buf.subarray(dest, n);
}

const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inputDir)[0];
const outName = name.endsWith('.in') ? name.slice(0, -3) + '.out' : name + '.out';
writeFileSync(outputDir + '/' + outName, dedup(readFileSync(inputDir + '/' + name)));
