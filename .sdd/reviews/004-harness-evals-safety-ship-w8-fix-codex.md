HEAD: 5da5f3b9d22c592209f0269650890aefd1c218a6 (working tree)

## Critique
### [HIGH] 事前実行した失敗テストが実装を workspace に残し、後続 Worker を迂回できる（prior: escalated with HIGH）
**Location**: packages/ai-core/src/harness/initializer.ts:282-287
**Issue**: 事前検証は長寿命 workspace 内で任意のテストコードを実行するだけで全 workspace の状態を復元しないため、失敗したテストが実装ファイルを作成して残すと、その後 Worker が作業しなくても正本テストを通せます。  
**Evidence**: `const run = await verifyFeature(params.session, feature, params.verifyTimeoutMs, scripts);` の後に判定しているのは `if (run.passed)` だけであり、`verifyFeature` が復元するのは検証スクリプトのみです（`await session.writeFile(file, entry.bytes.slice());`）。  
**Confidence**: high
**Proof**: `tests/add.test.mjs` が `../src/add.mjs` を書いた後に意図的に assertion を失敗させる fixture を追加し、Initializer が成功扱いにした後の `verifyFeature(add)` が Worker の変更なしで成功してしまうことを確認する。  
**Fix**: 受理前の各テストを、実運用 workspace を汚さない使い捨てコピー／使い捨て sandbox で実行するか、各実行後に検証テスト以外を含む workspace 全体を初期状態へ確実に復元する。成功・失敗・中断・再生成のいずれでも状態を残さないことを回帰テストで固定する。  

## Verdict
REQUEST_CHANGES

## Adjudication

| Finding | Decision | Evidence |
|---------|----------|----------|
| HIGH: a test that fails first can leave an implementation in the workspace | stands, lowered to MEDIUM; documented as a limitation | The mechanism is real, but the proposed fix does not close it. Reproduced without any pre-run: a test that writes a marker file and asserts that it already existed exits 1 on a clean workspace and 0 on the next run, so a Worker that calls `markFeaturePassing` twice gets the same pass even if the workspace is restored. A test written to change its own result defeats any check that only runs it. The harness treats its own agents' files as not hostile (research ADR-2). Written into plan.md (error handling) and `pdca/do.md`. |

The original HIGH (a test without assertions is accepted) is resolved: such a test succeeds in the first run and is refused.
Ship decision: GO.
