HEAD: 7f32a0fa5640d17deca322c3549b55a51bd8feea

## Critique

### [HIGH] `hub-guide-links` が gate から実行されない
**Location**: `specs/005-hub-alignment/plan.md:83-90,207-233`  
**Issue**: 計画は規則本体とテストだけを追加し、`mise.toml` の明示的な `--only` リストへ `hub-guide-links` を追加していないため、品質ゲートが新規規則を実行しない。  
**Evidence**: 計画は「`RULE_NAMES` に `"hub-guide-links"` を追加」とする一方で、ファイル計画に `mise.toml` がない。現状の `mise.toml:348` は `--only ... approval-config-scope` で終わり、新規規則を選択しない。`AGENTS.md:18,20` は、repository rules が `gate` に結線され、規則追加時も gate に組み込む運用を定めている。  
**Confidence**: high  
**Proof**: `hub-guide-links` だけを違反するモジュール文書を fixture に置いた後、`mise run check:repo-rules` が非ゼロ終了することを確認するテストを追加する。計画どおり `mise.toml` を変更しなければ、この確認は成功してしまう。  
**Fix**: File Structure Plan に `mise.toml` の変更を追加し、`tasks."check:repo-rules".run` の `--only` リストへ `hub-guide-links` を加える。規則数を 15 に更新する文書変更も、この実行経路の変更と同じコミットで行う。

### [HIGH] 新規規則が Req 2.3 の「リンク先だけを検査」に反して引用内容まで gate で拒否する
**Location**: `specs/005-hub-alignment/plan.md:90,173-179,212`  
**Issue**: `hub-guide-links` が節の存在と引用ブロックの段落数・出典を検査する設計は、Req 2.3 が限定する「リンク先の文字列が対応表と一致することだけ」の範囲を超える。  
**Evidence**: spec は「検査はネットワークに接続せず、解説ドキュメント内の**リンク先の文字列が 2.1 の表と一致することだけを確かめる**」とする（`specs/005-hub-alignment/spec.md:63-65`）。対して計画は「`## 本番ではどう作るか` 節が存在しない → 違反」および「引用ブロック…2 段落以上…出典…がない → 違反」を定義している。これは Zero-Tolerance List の unrequested behavior に当たる。  
**Confidence**: high  
**Proof**: 対応表どおりの URL を含み、2 段落の Markdown 引用を含む fixture を作る。Req 2.3 のリンク照合だけなら合格すべきだが、計画された `hub-guide-links` は失敗させる。  
**Fix**: `hub-guide-links` は対応表からの URL 抽出、一致／不足／余剰、非空走査、未作成モジュールの除外出力だけを担当させる。節の必須化は `check-docs.mjs` に残し、Req 2.5 の転載禁止・引用規約はテンプレート、解説文書、およびレビュー基準として扱う（この規則で内容を拒否しない）。

### [MEDIUM] 対応表パーサが「全19モジュールの唯一の定義」を保証しない
**Location**: `specs/005-hub-alignment/plan.md:62-66,166-168`  
**Issue**: 計画は 19 行の対応表を要求すると宣言しながら、検証契約では「0 行でないこと」しか保証しないため、行の削除・重複・想定外 ID によりモジュールが対応表と除外一覧の両方から静かに脱落し得る。  
**Evidence**: C2 は「19 行: `1-0`〜`4-5`、1 行 1 モジュール」とするが、パーサ契約は「`/^\d-\d$/` に一致する行を読む」「抽出行数が 0 件で失敗」とだけ定める。`Map<string, Set<string>>`（`plan.md:146`）では同一 ID の重複も上書き／併合され、重複を検出する契約がない。Req 2.1 はこの表をモジュール→ハブページ対応の「唯一の定義」と要求する（`spec.md:61-64`）。  
**Confidence**: high  
**Proof**: fixture の対応表から `4-5` 行を削除し、同時に `4-5` 文書も存在しない状態で規則を実行する。計画上は残りの文書を走査して合格し得るが、全モジュールの対応表という契約は破れている。  
**Fix**: 対応表に期待する ID 集合（`1-0`〜`1-3`、`2-1`〜`2-4`、`3-1`〜`3-6`、`4-1`〜`4-5`）を明示し、ちょうど 19 件・各 ID 一意・各行に少なくとも一つの有効なパス、を検証する。欠落、重複、想定外 ID の各 fixture を `check-repo-rules.test.mjs` に追加する。

### [MEDIUM] テーマ同期検査が文書化対象の派生トークンを検証しない
**Location**: `specs/005-hub-alignment/plan.md:125-129,193-201`  
**Issue**: 文書化対象には `--radius-sm/md/lg/xl` を含めるのに、同期テストは `:root` と `.dark` の値だけを比較するため、`@theme inline` 内の派生 radius と `--color-*` エイリアスのドリフトを検出できない。  
**Evidence**: 計画は「`--radius`（および派生 `--radius-sm/md/lg/xl`）の一覧表」を要求するが、テスト契約は「`:root`・`.dark` の全トークン名と値が双方向で完全一致」と限定している。実装上、派生 radius は `apps/web/app/globals.css:7-30` の `@theme inline` にあり、`:root`／`.dark` には存在しない。Req 3.3 は Tailwind v4 のテーマトークン名・値の文書化を要求する（`spec.md:76-79`）。  
**Confidence**: high  
**Proof**: `apps/web/app/globals.css` の `@theme inline` にある `--radius-sm` の式だけを変更し、`:root` と `.dark` を変えずに `scripts/check-web-theme.test.mjs` を実行する。計画どおりの検査では通過する。  
**Fix**: 文書の表を「`:root`／`.dark` のソース値」と「`@theme inline` の公開エイリアス・派生式」に分け、テストも両ブロックを双方向比較する。派生値を文書対象外にする選択なら、C7 とテーマ文書の対象記述から明示的に外す。

## Verdict
REQUEST_CHANGES


## Adjudication

| Finding | Decision | Evidence |
|---|---|---|
| [HIGH] `hub-guide-links` が gate から実行されない | stands | `mise.toml:348` の `tasks."check:repo-rules".run` が明示的な `--only` リストで 14 規則を指定しており、plan.md の File Structure Plan に `mise.toml` が欠落している |
| [HIGH] 新規規則が Req 2.3 の「リンク先だけを検査」に反して引用内容まで gate で拒否する | stands | `specs/005-hub-alignment/spec.md:63-64` はリンク先文字列と表の一致のみを検査範囲としており、引用の段落数・出典による拒否は範囲外 |
| [MEDIUM] 対応表パーサが「全19モジュールの唯一の定義」を保証しない | stands | `plan.md:146,166-168` は重複 ID 検出およびロードマップとの全モジュール突合を定めていない |
| [MEDIUM] テーマ同期検査が文書化対象の派生トークンを検証しない | stands | `apps/web/app/globals.css:7-31` の `@theme inline`（`--color-*`, `--radius-sm/md/lg/xl`）が同期テスト契約から漏れている |

**Caller Verdict**: `REQUEST_CHANGES`（4 件すべて stands: HIGH 2, MEDIUM 2 → `/sdd-remediate` で修正）
