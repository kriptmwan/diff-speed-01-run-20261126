// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns make.fun's own patch of { old, new } as one string, by the
// rule competition.yaml states: lines cut after every "\n" only (a "\r" is part
// of its line, a last line with no "\n" is a line too); the common prefix is
// kept, then the common suffix of what is left; between them Myers's greedy
// search, keeping on each diagonal the path reaching furthest into the old
// text, the deletion winning when a deletion and an insertion reach the same
// point, never moving past either text's end, pruning no edge diagonal, and
// following every run of equal lines as far as it goes; the first path to
// reach both ends is the script. The patch writes hunks with 3 kept lines of
// context, runs at most 6 kept lines apart sharing a hunk, deletions before
// insertions in each run, and a "%" line after a line that ends its text with
// no newline.
//
// How this is fast: the reference spends its time allocating one linked-list
// path object per (d, k) step and comparing line strings in every snake.
// Here every line is interned once to a small integer id (equal lines share
// one id), the search runs on flat Int32Arrays with zero allocation in its
// hot loop, snakes compare integers, and the V array of every depth is kept
// in one big Int32Array so the backtrack replays the exact same forward
// tie-break instead of rebuilding paths. Nothing is cached between cases:
// each run() call interns its own two texts from scratch.

/** Kept lines in a hunk before and after each change run. */
const CONTEXT = 3;

/** Run kinds inside the edit script. */
const KEEP = 0;
const DEL = 1;
const INS = 2;

/** One line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/**
 * A text's lines as integer ids, with the line strings beside them.
 * id = base * 2 + terminated, so "foo\n" and a bare "foo" are different ids
 * while sharing one interned base; equal lines share one id either way.
 * Returns [ids, strs]: ids an Int32Array, strs[i] the line's text.
 */
function tokenize(text, table, ids) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = last + (parts[last] !== '' ? 1 : 0);
  const out = new Int32Array(count);
  const strs = new Array(count);
  let at = 0;
  for (let i = 0; i < last; i++) {
    const part = parts[i];
    let base = ids.get(part);
    if (base === undefined) {
      base = ids.size;
      ids.set(part, base);
    }
    const id = base * 2 + 1;
    let line = table[id];
    if (line === undefined) {
      line = part + '\n';
      table[id] = line;
    }
    out[at] = id;
    strs[at] = line;
    at++;
  }
  if (parts[last] !== '') {
    const part = parts[last];
    let base = ids.get(part);
    if (base === undefined) {
      base = ids.size;
      ids.set(part, base);
    }
    const id = base * 2;
    let line = table[id];
    if (line === undefined) {
      line = part;
      table[id] = line;
    }
    out[at] = id;
    strs[at] = line;
  }
  return [out, strs];
}

/**
 * The edit script of a into b as runs [kind, count] in order, by the stated
 * rule: forward greedy Myers on flat arrays, then a backtrack that replays
 * the forward tie-break at every depth. a and b are Int32Arrays of line ids.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  // hist[d*d + k + d] = old lines consumed after d edits and the snake on
  // diagonal k, or -1 when no path reaches that diagonal. It grows by
  // doubling as the search deepens; the total is (D+1)^2 ints.
  let hist = new Int32Array(1024);
  hist.fill(-1);
  const ensure = (d) => {
    const need = (d + 1) * (d + 1);
    if (need <= hist.length) return;
    let cap = hist.length;
    while (cap < need) cap *= 4;
    const next = new Int32Array(cap);
    next.fill(-1);
    next.set(hist);
    hist = next;
  };
  // Depth 0: the snake from the first lines.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  hist[0] = x;
  let foundD = x >= n && x >= m ? 0 : -1;
  let foundK = 0;
  for (let d = 1; foundD < 0 && d <= n + m; d++) {
    ensure(d);
    const H = hist;
    const base = d * d;
    const prev = (d - 1) * (d - 1);
    const prow = prev + d - 1;
    for (let k = -d; k <= d; k += 2) {
      // The two edge diagonals have one candidate only; interior diagonals
      // have both, and their neighbours are always in range. A slot left
      // unwritten stays -1 from the array's fill, which means "no path".
      let xx;
      if (k === -d) {
        // Only the insertion from diagonal -(d-1), the first entry of the row.
        const insPrev = H[prev];
        if (insPrev < 0 || insPrev + d - 1 >= m) continue;
        xx = insPrev;
      } else if (k === d) {
        // Only the deletion from diagonal d-1, the last entry of the row.
        const delPrev = H[prow + d - 1];
        if (delPrev < 0 || delPrev >= n) continue;
        xx = delPrev + 1;
      } else {
        const delPrev = H[prow + k - 1];
        const insPrev = H[prow + k + 1];
        const canDel = delPrev >= 0 && delPrev < n;
        const canIns = insPrev >= 0 && insPrev - (k + 1) < m;
        if (!canDel && !canIns) continue;
        // Furthest into the old text wins; the deletion wins a tie.
        xx = canDel && (!canIns || delPrev + 1 >= insPrev) ? delPrev + 1 : insPrev;
      }
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      H[base + k + d] = xx;
      if (xx >= n && yy >= m) {
        foundD = d;
        foundK = k;
        break;
      }
    }
  }
  if (foundD < 0) throw new Error('diff-speed: the search ended without reaching both ends');
  // Backtrack from (foundD, foundK), replaying the forward choice at each
  // depth: the runs come out reversed, latest first.
  const rev = [];
  let k = foundK;
  for (let d = foundD; d >= 1; d--) {
    const base = d * d;
    const prev = (d - 1) * (d - 1);
    const px = hist[base + k + d];
    let prevK;
    let isDel;
    if (k === -d) {
      prevK = k + 1;
      isDel = false;
    } else if (k === d) {
      prevK = k - 1;
      isDel = true;
    } else {
      const delPrev = hist[prev + (k - 1) + (d - 1)];
      const insPrev = hist[prev + (k + 1) + (d - 1)];
      const canDel = delPrev >= 0 && delPrev < n;
      const canIns = insPrev >= 0 && insPrev - (k + 1) < m;
      isDel = canDel && (!canIns || delPrev + 1 >= insPrev);
      prevK = isDel ? k - 1 : k + 1;
    }
    const prevX = hist[prev + prevK + (d - 1)];
    const editX = prevX + (isDel ? 1 : 0);
    const snake = px - editX;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([isDel ? DEL : INS, 1]);
    k = prevK;
  }
  if (hist[0] > 0) rev.push([KEEP, hist[0]]);
  // Reverse into order, merging runs of one kind the walk split apart.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun[0] === kind) lastRun[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const table = [];
  const ids = new Map();
  const [a, aLines] = tokenize(input.old, table, ids);
  const [b, bLines] = tokenize(input.new, table, ids);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push([KEEP, suffix]);
  // Merge any kept runs the prefix/suffix joins split apart.
  const merged = [];
  for (const r of runs) {
    const lastRun = merged[merged.length - 1];
    if (lastRun !== undefined && lastRun[0] === r[0]) lastRun[1] += r[1];
    else merged.push([r[0], r[1]]);
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of merged) {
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
    if (kind === DEL) {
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
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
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
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
