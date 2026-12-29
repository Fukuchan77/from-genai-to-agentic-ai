HEAD: c1d3d49d20038285e60c40409868a5a2e567318f

## Critique

### [MEDIUM] Eviction can emit an unpaired low surrogate when the evicted part later resumes
**Location**: packages/ai-core/src/safety/sanitize.ts:1183
**Issue**: The `ending` eviction replaces and forgets a buffered high surrogate, but a later delta containing its low-surrogate half starts a new buffer and is emitted unpaired.
**Evidence**: 
> `this.send(oldest, "ending", out);`  
> `this.parts.delete(oldestKey);`

> `return hasHalfPair(text) ? \`${text.slice(0, -1)}\ufffd\` : text;`

`replaceHalfPair` repairs only a trailing high surrogate, so the newly buffered `\ude00` is passed through unchanged at `text-end`.
**Confidence**: high
**Proof**: Send `text-start(p0)`, `text-delta(p0, "\ud83d")`, then `text-start(p1)` through `text-start(p64)` to evict `p0`; eviction emits `"\ufffd"` and deletes `p0`. Next send `text-delta(p0, "\ude00")`, followed by `text-end(p0)`. The second delta creates a new `PartBuffer`; its final settlement emits `"\ude00"` because it is not a trailing high surrogate. The aggregate output for `p0` is `"\ufffd\ude00"`, for which `isWellFormed()` is false. The added tests cover the same pair across a step boundary, but not across the 64-part eviction boundary.

## Verdict
REQUEST_CHANGES

## Adjudication（2026-12-17、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| MEDIUM（上限で追い出した part が再開し、最初の差分が下位サロゲートで始まると単独になる） | 成立、フォローアップ | 実行可能な構文は通らず、安全性には影響しない。64 個を超える part を同時に開き、追い出された part の上位サロゲートの直後で再開する極端な入力だけで起こる。同じ指摘への修正と再審査を 2 回行ったので、止めて報告する（AGENTS.md） |

Verdict は REQUEST_CHANGES だが、CRITICAL と HIGH は残っていない。
