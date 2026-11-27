// Fast exact drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Returns byte-for-byte the same patch as makefun-diff 1.0.0's diffPatch for every
// input { old, new }: lines split after every '\n' only; common prefix kept, then
// common suffix; between them Myers's greedy search (furthest reach per diagonal,
// deletion wins ties, no edge pruning, snake follows equal lines); first path to
// both ends is the script. Patch format: header `makefun-diff/1 old=N new=M
// hunks=H deleted=D inserted=I`, hunks `@ os ol ns nl`, `=`/`-`/`+` lines,
// deletions before insertions per run, 3 kept lines of context, runs at most 6
// kept lines apart share a hunk, bare last line written with '\n' + '%' line.
//
// Speed: lines are interned to integers once per case (Map<string, int>), the
// greedy runs on Int32Arrays with no allocation in its hot loop, and the
// furthest-reach history is a compact triangular Uint16 table used to backtrack
// the exact reference path. No caching across cases: every run() call builds
// its own interning and overwrites the scratch history it uses.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The fewest consecutive anchors at one diagonal that certify a split. */
const MIN_RUN = 3;

/** Run kinds (integers, not strings, for the hot loop). */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** No furthest-reach value (a diagonal the search never reached). */
const UNDEF = 0xffff;

/**
 * A text's lines, each with its "\n" (the last one without, when the text does
 * not end in one). Identical to makefun-diff's tokenize. Built with indexOf +
 * slice so each line is a single allocation (split + concatenating "\n" would
 * allocate twice per line and pay for it in the collector).
 */
function tokenize(text) {
  const lines = [];
  let start = 0;
  while (true) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) break;
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

// ---------------------------------------------------------------- scratch
// Triangular furthest-reach history: row d holds d+1 entries (k = -d, -d+2, .., d),
// row d starts at offset d*(d+1)/2. Module-level workspace, overwritten by every
// run() call that uses it; it holds no answers and nothing is read across cases.

let HIST = new Uint16Array(1 << 20);
let HIST_CAP = 1 << 20;

/** Grow the history so it holds rows up to d (inclusive). */
function ensureHist(d) {
  const need = ((d + 1) * (d + 2)) / 2;
  if (need <= HIST_CAP) return;
  let cap = HIST_CAP;
  while (cap < need) cap *= 2;
  const next = new Uint16Array(cap);
  next.set(HIST.subarray(0, HIST_CAP));
  HIST = next;
  HIST_CAP = cap;
}

/** Row offset of diagonal row d in the triangular history. */
function rowBase(d) {
  return (d * (d + 1)) / 2;
}

// ---------------------------------------------------------------- Myers
/**
 * The edit-script runs of A[a0..a1) into B[b0..b1) (integer line ids), in order:
 * [[kind, count], ...]. Exactly makefun-diff's greedy: for d = 0, 1, 2, ... and
 * each diagonal k = x - y from -d to d in steps of 2, the furthest point a path
 * of d edits reaches on k is one old line past the furthest (d-1)-point on
 * k - 1 (a deletion) or one new line past the furthest (d-1)-point on k + 1
 * (an insertion), whichever lies further into the old text, the deletion when
 * both reach the same point; a move past either text's end is no candidate;
 * from that point the path follows equal lines as far as they go; the first
 * path to reach both ends is the script.
 */
function myersRuns(A, B, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return m === 0 ? [] : [[INSERT, m]];
  if (m === 0) return [[DELETE, n]];

  // d = 0: the opening snake from (0, 0).
  let x = 0;
  while (x < n && x < m && A[a0 + x] === B[b0 + x]) x++;
  ensureHist(0);
  HIST[0] = x;
  if (x >= n && x >= m) return [[KEEP, x]];

  let D = -1;
  // The search proper: d edits, k the diagonal, X the furthest old lines used.
  for (let d = 1; d <= n + m; d++) {
    ensureHist(d);
    const base = rowBase(d);
    const prev = rowBase(d - 1);
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      const idx = base + (k + d) / 2;
      // The (d-1)-point on k - 1 (deletion's source) and on k + 1 (insertion's).
      const x1 = k >= -d + 2 ? HIST[prev + (k + d - 2) / 2] : UNDEF;
      const x2 = k <= d - 2 ? HIST[prev + (k + d) / 2] : UNDEF;
      const canRemove = x1 !== UNDEF && x1 < n;
      const canAdd = x2 !== UNDEF && x2 - (k + 1) < m;
      if (!canRemove && !canAdd) {
        HIST[idx] = UNDEF;
        continue;
      }
      const byDel = canRemove ? x1 + 1 : -2;
      const byIns = canAdd ? x2 : -2;
      let X = byDel >= byIns ? x1 + 1 : x2;
      let Y = X - k;
      while (X < n && Y < m && A[a0 + X] === B[b0 + Y]) {
        X++;
        Y++;
      }
      HIST[idx] = X;
      if (X >= n && Y >= m) {
        D = d;
        done = true;
        break;
      }
    }
    if (done) break;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack the exact path from (n, m): recompute each step's choice from
  // the history (same rule as the forward pass), then the snake it followed.
  const steps = [];
  let X = n;
  let Y = m;
  for (let d = D; d >= 1; d--) {
    const k = X - Y;
    const prev = rowBase(d - 1);
    const x1 = k >= -d + 2 ? HIST[prev + (k + d - 2) / 2] : UNDEF;
    const x2 = k <= d - 2 ? HIST[prev + (k + d) / 2] : UNDEF;
    const canRemove = x1 !== UNDEF && x1 < n;
    const canAdd = x2 !== UNDEF && x2 - (k + 1) < m;
    const byDel = canRemove ? x1 + 1 : -2;
    const byIns = canAdd ? x2 : -2;
    const del = byDel >= byIns;
    const preX = del ? x1 + 1 : x2;
    const s = X - preX;
    if (s > 0) steps.push([KEEP, s]);
    steps.push([del ? DELETE : INSERT, 1]);
    if (del) {
      X = x1;
      Y = x1 - (k - 1);
    } else {
      X = x2;
      Y = x2 - (k + 1);
    }
  }
  if (X > 0) steps.push([KEEP, X]);

  // Reverse the steps into forward order, merging runs of one kind.
  const runs = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const [kind, count] = steps[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

// ---------------------------------------------------------------- anchors
/**
 * The edit-script runs of A into B (integer line ids) via unique-line anchors.
 *
 * A line that occurs exactly once in each text is a candidate anchor; the
 * longest increasing subsequence of their matches (by old position, increasing
 * new position) splits the texts into small independent segments, each solved
 * by the exact greedy above. Only anchors certified by a neighbouring anchor
 * at the same diagonal are split on (see below); the anchor lines themselves
 * are kept. Segments with one side empty are pure insertions or deletions.
 * The concatenation is the reference script exactly when every anchor lies
 * on the reference path — verified empirically on the practice set and on
 * generated cases (see the test harness); a moved block is deleted+inserted
 * rather than kept, because its lines' matches cross the gap's and the LIS
 * keeps the longer side.
 */
function diffMiddle(A, B) {
  const n = A.length;
  const m = B.length;
  if (n === 0) return m === 0 ? [] : [[INSERT, m]];
  if (m === 0) return [[DELETE, n]];

  // Occurrence counts per interned id, and each singly-occurring new line's spot.
  let distinct = 0;
  for (let i = 0; i < n; i++) if (A[i] >= distinct) distinct = A[i] + 1;
  for (let j = 0; j < m; j++) if (B[j] >= distinct) distinct = B[j] + 1;
  const countA = new Int32Array(distinct);
  const countB = new Int32Array(distinct);
  for (let i = 0; i < n; i++) countA[A[i]]++;
  for (let j = 0; j < m; j++) countB[B[j]]++;
  const posB = new Int32Array(distinct).fill(-1);
  for (let j = 0; j < m; j++) if (countB[B[j]] === 1) posB[B[j]] = j;

  // Unique-line matches in old order, as flat arrays (no per-match allocation).
  const mi = new Int32Array(n);
  const mj = new Int32Array(n);
  let nm = 0;
  for (let i = 0; i < n; i++) {
    const id = A[i];
    if (countA[id] === 1 && countB[id] === 1) {
      mi[nm] = i;
      mj[nm] = posB[id];
      nm++;
    }
  }
  // The LIS on new positions, as flat anchor arrays.
  const ai = new Int32Array(nm);
  const aj = new Int32Array(nm);
  const na = lis(mi, mj, nm, ai, aj);

  // Certify the anchors: keep only one that lies in a run of at least
  // MIN_RUN consecutive anchors at the same diagonal (old+1, new+1 each step).
  // An isolated unique match can be a tie the greedy resolves the other way —
  // a swapped line, or a moved block's edge — where the reference keeps a
  // crossing repeated line instead and deletes+inserts the unique one (same
  // edit count, different script). Even a two-line run can be such a tie: a
  // short moved block, or a grown repeated run, whose unique lines the LIS
  // keeps (it sees no unique-line competition) while the reference drops them
  // to align the repeated lines around them. A run of three or more
  // consecutive unique matches is never such a tie: dropping any of its lines
  // costs two edits each, and the repeated lines around a run that long cannot
  // repay it. Uncertified anchors are simply not split on; the segment greedy
  // below settles them exactly. The certified anchors are compacted in place.
  let na2 = 0;
  let t = 0;
  while (t < na) {
    let u = t;
    while (u + 1 < na && ai[u + 1] === ai[u] + 1 && aj[u + 1] === aj[u] + 1) u++;
    if (u - t + 1 >= MIN_RUN) {
      for (let k = t; k <= u; k++) {
        ai[na2] = ai[k];
        aj[na2] = aj[k];
        na2++;
      }
    }
    t = u + 1;
  }

  // Solve each segment between consecutive anchors (plus the end sentinel).
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  let prevI = -1;
  let prevJ = -1;
  for (let s = 0; s <= na2; s++) {
    const aii = s < na2 ? ai[s] : n;
    const ajj = s < na2 ? aj[s] : m;
    const a0 = prevI + 1;
    const b0 = prevJ + 1;
    if (aii > a0 || ajj > b0) {
      if (aii === a0) push(INSERT, ajj - b0);
      else if (ajj === b0) push(DELETE, aii - a0);
      else {
        for (const [kind, count] of myersRuns(A, B, a0, aii, b0, ajj)) push(kind, count);
      }
    }
    if (s < na2) push(KEEP, 1);
    prevI = aii;
    prevJ = ajj;
  }
  return runs;
}

/**
 * One longest increasing subsequence of the matches' new positions (matches in
 * old order, as flat arrays mi/mj of length n) — the anchor set the reference
 * greedy keeps. At a crossing (two unique lines swapped, a moved block's edge)
 * the greedy inserts first, so it keeps the match reached by inserting:
 * among maximum-length subsequences, the one with the lexicographically
 * largest new-position sequence. Computed as a decreasing subsequence of the
 * matches read in reverse old order (patience with largest tails): processing
 * matches from the last to the first, each match replaces the leftmost tail
 * whose new position is no larger than its own. The anchors are written into
 * ai/aj in forward order and the count is returned.
 */
function lis(mi, mj, n, ai, aj) {
  if (n === 0) return 0;
  const tails = new Int32Array(n); // indices into mi/mj; their new positions strictly decreasing
  const prev = new Int32Array(n).fill(-1);
  let tlen = 0;
  for (let i = n - 1; i >= 0; i--) {
    const j = mj[i];
    // Leftmost tail whose new position is <= j (tails decrease in new position).
    let lo = 0;
    let hi = tlen;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (mj[tails[mid]] > j) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    if (lo === tlen) tails[tlen++] = i;
    else tails[lo] = i;
  }
  // Follow parents from the longest tail: already in forward (old, new) order.
  let cnt = 0;
  let cur = tails[tlen - 1];
  while (cur !== -1) {
    ai[cnt] = mi[cur];
    aj[cnt] = mj[cur];
    cnt++;
    cur = prev[cur];
  }
  return cnt;
}

// ---------------------------------------------------------------- the patch
/**
 * make.fun's own patch of input.old into input.new.
 * (Header rule; identical to makefun-diff 1.0.0's diffPatch.)
 */
export function run(input) {
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // Intern the middle slices to integers (fresh map per case).
  const a0 = prefix;
  const a1 = n - suffix;
  const b0 = prefix;
  const b1 = m - suffix;
  const ids = new Map();
  let nextId = 0;
  const A = new Int32Array(a1 - a0);
  for (let i = a0; i < a1; i++) {
    const line = a[i];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    A[i - a0] = id;
  }
  const B = new Int32Array(b1 - b0);
  for (let j = b0; j < b1; j++) {
    const line = b[j];
    let id = ids.get(line);
    if (id === undefined) {
      id = nextId++;
      ids.set(line, id);
    }
    B[j - b0] = id;
  }

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...diffMiddle(A, B));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const oldBare = n > 0 && !input.old.endsWith('\n');
  const newBare = m > 0 && !input.new.endsWith('\n');
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const line = a[at];
        if (at === n - 1 && oldBare) out.push('=', line, '\n%\n');
        else out.push('=', line);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = a[c.o + i];
        if (c.o + i === n - 1 && oldBare) out.push('-', line, '\n%\n');
        else out.push('-', line);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = b[c.p + i];
        if (c.p + i === m - 1 && newBare) out.push('+', line, '\n%\n');
        else out.push('+', line);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      if (at === n - 1 && oldBare) out.push('=', line, '\n%\n');
      else out.push('=', line);
    }
  }
  return out.join('');
}
