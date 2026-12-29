HEAD: 008f004ba49b6d95815c7850e54e1474b9894a8f

## Critique
### [MEDIUM] `finish` / `abort` 境界で lone high surrogate が境界後に漏れる
**Location**: `packages/ai-core/src/safety/sanitize.ts:1060`
**Issue**: 境界処理が末尾の high surrogate を保持したままにするため、`finish` または `abort` より後に `text-delta` / `reasoning-delta` が出力され、境界前フラッシュとチャンク順序の契約を破ります。  
**Evidence**:
```ts
const keep = last >= 0xd800 && last <= 0xdbff ? 1 : 0;
send += neutralize(this.held.slice(0, this.held.length - keep));
this.held = this.held.slice(this.held.length - keep);
```

```ts
if (ending) this.send(part, "boundary", out);
out.push(chunk);
```

```ts
for (const part of this.parts.values()) this.send(part, "final", out);
```
**Confidence**: high  
**Proof**: 次の入力を考えます。

```ts
{ type: "text-start", id: "t" }
{ type: "text-delta", id: "t", delta: "x\n\ud83d" }
{ type: "finish" }
// source closes
```

最初の delta は `"x\n"` を送信し、末尾の `\ud83d` を `held` に残します。`finish` は `boundary` として処理されますが、上記の `keep = 1` により delta を送らずに high surrogate を保持したまま `finish` を出力します。続く source close 時の `sanitizer.finish()` が `final` として `"\ud83d"` を送るため、出力順は次になります。

```ts
{ type: "text-start", id: "t" }
{ type: "text-delta", id: "t", delta: "x\n" }
{ type: "finish" }
{ type: "text-delta", id: "t", delta: "\ud83d" } // finish 後
```

同じ問題は `abort` にも発生し、保持していた `providerMetadata` も終了チャンクより後にしか出せません。既存の surrogate テストは `PING` を境界にして pair の後半を必ず供給しており、`finish-step`、`reset-step`、`finish`、`abort` の各境界に high surrogate を置く経路を検証していません。

## Verdict
REQUEST_CHANGES

## Adjudication（2026-12-17、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| MEDIUM（`finish` / `abort` の後に単独の上位サロゲートが出る） | 成立、修正済み | ソースが閉じたときの最終フラッシュが、終了チャンクの後に保留していた 1 文字を出す。`75d5d5f` で、終了時は U+FFFD にして保留中のメタデータとともに終了チャンクの前に送り、バッファを空にした。新しいテスト 4 件は修正を戻すと落ちる |
