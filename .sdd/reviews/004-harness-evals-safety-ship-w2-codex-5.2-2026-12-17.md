HEAD: dfd93168e186f7975a296348d8b4855b29c150c6

## Critique
### [CRITICAL] ステップ境界の flush 後に未完リンクを再結合できる
**Location**: packages/ai-core/src/safety/sanitize.ts:1156
**Issue**: `finish-step` と `reset-step` は未完構文を final flush する一方で part state を削除しないため、後続 delta がすでに送った断片を executable link に完成させられます。
**Evidence**: `"finish-step"` と `"reset-step"` は `ENDING_CHUNKS` に含まれていますが、処理は `if (ending) this.send(part, true, out);` のみで、`this.parts.delete(...)` を行っていません。
**Confidence**: high
**Proof**:
```ts
[
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "[x](java" },
  { type: "finish-step" },
  { type: "text-delta", id: "t", delta: "script:alert(1))" },
  { type: "text-end", id: "t" },
]
```
この出力の text delta 連結値は `[x](javascript:alert(1))` になり、`sanitizeText` を再実行すると削除されます。同じ分岐を通る `reset-step` でも再現します。

### [MEDIUM] interleaved part の delta 順序が start 順に並べ替えられる
**Location**: packages/ai-core/src/safety/sanitize.ts:1156
**Issue**: 非テキスト chunk 前の flush が `Map` の挿入順で全 part を送るため、実際の delta 到着順を保存しません。
**Evidence**: `for (const part of this.parts.values()) { ... this.send(part, false, out); }`
**Confidence**: high
**Proof**:
```ts
[
  { type: "text-start", id: "a" },
  { type: "text-start", id: "b" },
  { type: "text-delta", id: "b", delta: "B" },
  { type: "text-delta", id: "a", delta: "A" },
  { type: "data-ping", data: 1 },
]
```
入力 delta 順は `b` → `a` ですが、`data-ping` 前に生成される delta は Map 挿入順の `a` → `b` になります。

### [MEDIUM] 結合された delta から先行 provider metadata が失われる
**Location**: packages/ai-core/src/safety/sanitize.ts:1136
**Issue**: 同一 part の複数 delta が flush 前に蓄積されると、最後の `providerMetadata` だけが保持され、先行 delta の metadata は出力から消えます。
**Evidence**: `if (providerMetadata !== undefined) part.metadata = providerMetadata;`
**Confidence**: high
**Proof**:
```ts
[
  { type: "text-start", id: "t" },
  {
    type: "text-delta",
    id: "t",
    delta: "a",
    providerMetadata: { provider: { token: 1 } },
  },
  {
    type: "text-delta",
    id: "t",
    delta: "b\n",
    providerMetadata: { provider: { token: 2 } },
  },
  { type: "text-end", id: "t" },
]
```
出力は `delta: "ab\n"` に後者の `{ token: 2 }` だけを付け、`{ token: 1 }` を復元できません。

### [MEDIUM] 未終了 part を無制限に保持する
**Location**: packages/ai-core/src/safety/sanitize.ts:1107
**Issue**: end されない固有 ID の start または orphan delta が流れ続けると、`parts` Map が part 数に比例して増え続けます。
**Evidence**: `private readonly parts = new Map<string, PartBuffer>();` と `this.parts.set(key, new PartBuffer(deltaType, id));` に容量上限・失効処理がなく、削除は `*-end` 時だけです。
**Confidence**: high
**Proof**:
```ts
for (let index = 0; ; index++) {
  yield { type: "text-start", id: `part-${index}` };
  yield { type: "text-delta", id: `part-${index}`, delta: "[x](java" };
}
```
各 part の held text は 512 文字未満でも、接続が終了しない限り `Map` と各 `PartBuffer` が無制限に増加します。

### [LOW] `finish-step` 後の継続 delta を安全性テストが検証していない
**Location**: packages/ai-core/src/safety/sanitize.test.ts:1704
**Issue**: `finish-step` のテストがただちに `finish` するため、step 境界後に同じ part が継続するケースで安全性が壊れても green のままです。
**Evidence**:
```ts
{ type: "finish-step" },
{ type: "finish" },
```
**Confidence**: high
**Proof**:
```ts
[
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "[x](java" },
  { type: "finish-step" },
  { type: "text-delta", id: "t", delta: "script:alert(1))" },
  { type: "text-end", id: "t" },
]
```
このケースを `expectNothingLeftToRemove` で検証すると、現在の実装は失敗します。

### [LOW] 網羅的な streaming property test が reasoning part に適用されていない
**Location**: packages/ai-core/src/safety/sanitize.test.ts:1024
**Issue**: 二分割・一文字分割・512 文字境界・neutralize の property test は `text-*` chunk 専用 helper を使っており、`reasoning-*` chunk の同等の境界条件を保証しません。
**Evidence**: `part()` は常に `{ type: "text-start" }`、`{ type: "text-delta" }`、`{ type: "text-end" }` を生成しています。
**Confidence**: high
**Proof**:
```ts
[
  { type: "reasoning-start", id: "r" },
  { type: "reasoning-delta", id: "r", delta: `<x ${"a".repeat(510)}` },
  { type: "reasoning-delta", id: "r", delta: " onclick=alert(1)>" },
  { type: "reasoning-end", id: "r" },
]
```
reasoning 用の上限処理だけが raw flush する回帰が入っても、現在の長大・境界 property test は検出しません。

### [LOW] abort のテストが完成済みの危険な保留構文を検証していない
**Location**: packages/ai-core/src/safety/sanitize.test.ts:1694
**Issue**: abort test は単体では無害な未完リンクだけを確認しているため、abort 時だけ sanitize を迂回する回帰を検出できません。
**Evidence**: `delta: "a [x](javas"` と `expect(textOf(output)).toBe("a [x](javas")`
**Confidence**: high
**Proof**:
```ts
[
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "[x](javascript:alert(1))" },
  { type: "abort", reason: "user" },
]
```
abort 分岐だけが raw flush に変わっても既存 test は通りますが、この入力の連結出力は `sanitizeText` により追加削除されます。

## Verdict
REJECT

## Adjudication（2026-12-17、コーディネーター）

| 指摘 | 判定 | 根拠 |
|---|---|---|
| CRITICAL（`finish-step` の後の継続で未完リンクが完成する） | 成立、修正済み | 一時テストで再現（`[x](java` + `finish-step` + `script:alert(1))` が `[x](javascript:alert(1))` になり、再サニタイズで除去される）。`b00673e` で未完の部分を中和して送り、バッファを空にした。修正を戻すと新しいテスト 7 件が落ちる |
| MEDIUM（part をまたぐ delta の順序） | 設計どおり、変更なし | 別の ID の part は独立で、UI は ID ごとに適用する。同じ ID の順序と、ほかのチャンクとの順序は保たれる |
| MEDIUM（複数 delta の providerMetadata の先行分が消える） | 変更なし、テストと注釈を追加 | AI SDK のリーダーも最後のメタデータを使う。マージすると送られていない値になる |
| MEDIUM（開いた part の上限がない） | 成立、修正済み | `MAX_OPEN_PARTS = 64`、超えたら最も古いものを中和して手放す |
| LOW 3 件（テストの抜け） | 成立、テストを追加 | `finish-step` の継続、reasoning の境界、abort で完成済みの危険な構文 |
