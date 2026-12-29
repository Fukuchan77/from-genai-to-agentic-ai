HEAD: 5da5f3b9d22c592209f0269650890aefd1c218a6

## Critique
### [HIGH] 空の検証テストを正本として受理し、未実装の機能を合格にできる
**Location**: packages/ai-core/src/harness/initializer.ts:129-135
**Issue**: Initializer は非空であることしか検証しないため、アサーションを持たない `node:test` を正本化し、後続の検証を通過させられます。
**Evidence**: 受理条件は `"if (text.trim() === \"\")"` のみであり、テスト fixture 自体も `"test(\"add\", () => {});"` を正常な `ADD_TEST` として渡しています（`initializer.test.ts:56`）。`verifyFeature` は `"run.exitCode === 0 && !timedOut"` だけで合格にします（`verify.ts:73-75`）。これは「検証テストを実行して、成功した場合に限り `passes` を `true` に更新する」という Req 2.3（`specs/004-harness-evals-safety/spec.md:82`）を実質的に無効化し、非空虚なテストを要求する憲章（`.sdd/memory/constitution.md:97-98`）および Zero-Tolerance List の fake pass 禁止（`/Users/k-fukuda/.agents/skills/adversarial-review/SKILL.md:35-39`）に反します。
**Confidence**: high
**Proof**: `runInitializer` 後に `verifyFeature` を呼ぶ回帰テストで、`test("add", () => {});` を含む canonical script が未実装の workspace に対して `passed: false` になることを要求してください。現状は `passed: true` になります。
**Fix**: Initializer の成果物を受理する前に、コンテナ内の未実装 workspace で各 canonical test を実行し、少なくとも初期状態では失敗することを必須にしてください。あわせて、Initializer が実装コードを事前作成できないようにしてください。

### [MEDIUM] 検証済みでない後から変化したバイト列を canonical script として登録できる
**Location**: packages/ai-core/src/harness/initializer.ts:123-135
**Issue**: `readFile()` が返した可変 `Uint8Array` をコピーせず保持し、全 artifact の検査後に初めて canonical registry へ登録するため、検査と登録の間にバイト列が変わると未検証の内容を正本化できます。
**Evidence**: `readArtifact` は `"bytes = await session.readFile(...)"` の返却値をそのまま `Artifact` として返し（`initializer.ts:120-135`）、`inspectArtifacts` はそれを配列に保持したまま別ファイルを読む await を続けます（`:171-178`）。コピーはその後の `"scripts.register(featureId, bytes)"` でしか行われません（`:294-296`）。一方、ポート契約は可変の `Uint8Array` を返すだけで不変性を保証していません（`ports/workspace-sandbox.ts:29-30`）。これは C14 が求める「Initializer が作った各テストの内容と SHA-256 をホストが保持する」正本化（`specs/004-harness-evals-safety/plan.md:252`）と一致しません。
**Confidence**: medium
**Proof**: `tests/add.test.mjs` の読み取り時に返した配列を保持し、`progress.md` の読み取り時にその配列を同じ長さの弱いテスト内容へ書き換える `WorkspaceSession` を使うテストを追加してください。canonical hash が初回に読んだ内容の hash と一致することを要求すると、現状は失敗します。
**Fix**: `readArtifact` が `readFile()` の直後に `bytes.slice()` で所有コピーを作り、そのコピーだけをサイズ検査・空判定・canonical registration に使ってください。

### [MEDIUM] Initializer の「実装しない」境界がツールで強制されず、全機能を事前実装できる
**Location**: packages/ai-core/src/harness/initializer.ts:229-235
**Issue**: Initializer は任意パスへ書ける `writeFile` と任意 argv の `runCommand` を受け取るため、プロンプトが禁止する実装コードや余分なファイルを workspace に残せます。
**Evidence**: Prompt は `"作るのは feature_list.json、検証テスト、progress.md だけです。機能の実装はしないでください。"` と定めます（`prompts.ts:17`）。しかし Initializer が構成する `createHarnessTools({ role: "initializer" })`（`initializer.ts:229-235`）の `writeFile` は `.git/` しか拒否せず（`tools.ts:353-389`）、`runCommand` も任意の argv を実行します（`tools.ts:395-418`）。余分な実装は後続の `git add -A` でコミット対象にもなります（`tools.ts:461-468`）。これは Worker が未完了機能を一つずつ作業する二層フロー（Req 2.2、`spec.md:81`）を迂回する未要求の副作用であり、Zero-Tolerance List の unrequested behavior（`adversarial-review/SKILL.md:25-26`）に該当します。
**Confidence**: high
**Proof**: `feature_list.json`、テスト、`progress.md` に加えて `src/all-features.mjs` を書く scenario を渡し、`runInitializer` が `initialized` を返しつつそのファイルが workspace に残ることを確認してください。
**Fix**: Initializer run 後に workspace のファイル集合を検査し、`feature_list.json`、`progress.md`、canonical feature IDs に対応する `tests/<id>.test.mjs` 以外を拒否して一回だけ再生成してください。可能なら Initializer 用の write capability もこの allowlist に制限してください。

### [LOW] Initializer の feature list では重複 JSON キーを拒否しない
**Location**: packages/ai-core/src/harness/initializer.ts:146
**Issue**: Initializer 出力は `JSON.parse` 経由の `parseFeatureList` を使うため、同一キーを複数回書いた feature list を最後の値だけで受理します。
**Evidence**: `parseList` は `"list = parseFeatureList(text)"` のみを呼びます（`initializer.ts:144-151）。`parseFeatureList` の JSON parser は duplicate key を検出しません（`feature-list.ts:65-80`）。対照的に、container copy の比較では `"JSON.parse keeps only the last value"` として repeated key を明示的に `unparsable` 扱いにしています（`feature-list.ts:203-218`、`feature-list.test.ts:343-353`）。実装ノートも「同じキーを繰り返す写しは `unparsable`」と定めています（`tasks.md:818`）。
**Confidence**: high
**Proof**: `{"features":[<forged feature>],"\\u0066eatures":[<valid feature>]}` を `feature_list.json` として渡す Initializer test を追加し、`initializer-failed` と一回の再生成を要求してください。現状は最後の `features` だけを採用して `initialized` になります。
**Fix**: duplicate-key 検査を `parseFeatureList` の入力にも適用し、モデルが作った initial feature list と Worker が残した copy の両方で同じ厳格な JSON 解析を使ってください。

### [LOW] Worker prompt は `runCommand` で守れない制約を「禁止済み」と説明している
**Location**: packages/ai-core/src/harness/prompts.ts:48
**Issue**: Worker prompt はコマンド経由のテスト・feature list 改変も不可能であると伝えますが、`runCommand` はそれらを書き換える任意の argv を拒否しません。
**Evidence**: Prompt は `"コマンドを使う場合も含めて変更しないでください"` と断言します（`prompts.ts:48`）。一方、Worker の `runCommand` は `session.exec(argv, ...)` をそのまま呼びます（`tools.ts:406-418`）ので、例えば Node の組み込み filesystem API を使う argv で `/work/tests/<id>.test.mjs` を変更できます。`writeFile` のみが Worker の `tests/` と `feature_list.json` を拒否します（`tools.ts:368-390`）。
**Confidence**: high
**Proof**: Worker role の harness tools に対して、`node -e` で `/work/tests/add.test.mjs` を書き換える `runCommand` を呼ぶ回帰テストを追加してください。現状は `writeFile` のような拒否になりません。
**Fix**: コマンド実行でも保護対象への書込みを防げる execution policy を導入するか、少なくとも prompt を「`writeFile` では変更できず、canonical test は authoritative verification 前に復元される」と実装どおりに修正してください。

## Verdict
REJECT

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: a test without assertions is accepted | stands, escalated | Reproduced: `node --test` on `test("add", () => {});` exits 0, and `verifyFeature` passes on exit code 0. The plan does not say that the tests are run before the first session, so the fix needs a decision. |
| MEDIUM: bytes could change between check and registration | dismissed as a defect; hardening only | Needs a session that keeps and changes the array it returned. The fake workspace returns a copy and the Docker one parses a fresh archive. |
| MEDIUM: the Initializer can write implementation code | escalated with the HIGH finding | The plan lets the Initializer write anywhere but `.git/`. Requiring every test to fail before the first session would also refuse a workspace that already implements a feature. |
| LOW: repeated JSON keys in the first feature list | stands, LOW | The host keeps the parsed list and overwrites the workspace file from it, so the forged text does not survive. |
| LOW: the Worker prompt claims commands cannot change the tests | dismissed | The line is an instruction ("do not change"), not a claim that it is impossible. The canonical tests are restored before each verification. |

Verdict after adjudication: REQUEST_CHANGES.
