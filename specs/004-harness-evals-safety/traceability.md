# harness-evals-safety（Milestone 4）— トレーサビリティ

`/sdd-tasks` が生成した骨格。Test と Commit の列は `/sdd-ship` が実装の検証後に埋める。

ID の規約: spec.md と plan.md は `REQ-###` / `DES-#.#` の見出しを持たないため、001〜003 と同じく次の ID を使う。

- **Requirement**: spec.md の受け入れ基準番号（`X.Y`）
- **REQ-ID**: 要件グループの安定 ID（`REQ-001`〜`REQ-006` が Requirement 1〜6）
- **Design**: plan.md のコンポーネント ID（`C1`〜`C22`。plan の Requirements Traceability の対応どおり）
- **Task**: `tasks.md` のサブタスク ID（`T-#.#`）
- **Test** / **Commit**: `/sdd-ship` が記入する

| Requirement | REQ-ID | Design | Task | Test | Commit |
|-------------|--------|--------|------|------|--------|
| 1.1 | REQ-001 | C2, C5, C18 | T-2.1, T-9.2, T-10.1, T-10.2, T-10.3, T-11.5, T-11.6, T-24.2 | `packages/ai-core/src/context/token-budget.test.ts`, `packages/ai-core/src/summarize/tokens.test.ts` | bb49dc4, a741a5f |
| 1.2 | REQ-001 | C2 | T-10.2, T-21.4 |  |  |
| 1.3 | REQ-001 | C2, C20 | T-10.2, T-10.3, T-11.6, T-22.1, T-22.3, T-24.2 |  |  |
| 1.4 | REQ-001 | C4 | T-11.1, T-11.2, T-11.4, T-11.5 | `packages/ai-core/src/rag/db/schema.db.test.ts`, `packages/ai-core/src/rag/db/client.pg.test.ts` | adf3f8a, 81e1045, 8bb9254 |
| 1.5 | REQ-001 | C3, C6, C18 | T-2.1, T-6.1, T-6.2, T-8.3 | `packages/ai-core/src/context/disclosure.test.ts`, `packages/ai-core/src/summarize/tokens.test.ts` | 0d9ba17, a741a5f |
| 1.6 | REQ-001 | C2 | T-10.2, T-10.3 |  |  |
| 1.7 | REQ-001 | C4 | T-11.1, T-11.2, T-11.3, T-11.4, T-11.5, T-11.6, T-22.1, T-24.2 | `packages/ai-core/src/rag/db/schema.db.test.ts`, `packages/ai-core/src/rag/db/client.pg.test.ts` | adf3f8a, 81e1045, 8bb9254 |
| 1.8 | REQ-001 | C1, C5 | T-3.1, T-3.2, T-3.3, T-3.4, T-3.5 |  |  |
| 1.9 | REQ-001 | C2 | T-10.2, T-21.4 |  |  |
| 2.1 | REQ-002 | C14 | T-17.1, T-17.7 | `packages/ai-core/src/harness/feature-list.test.ts` | fd0a007, 40c67ef |
| 2.2 | REQ-002 | C14 | T-17.4, T-17.8 | `packages/ai-core/src/harness/progress-log.test.ts` | abfa7e6 |
| 2.3 | REQ-002 | C14 | T-17.2, T-17.3, T-17.6, T-17.8 |  |  |
| 2.4 | REQ-002 | C14 | T-17.3, T-17.6 |  |  |
| 2.5 | REQ-002 | C14 | T-17.4, T-17.6, T-17.10 | `packages/ai-core/src/harness/progress-log.test.ts` | abfa7e6 |
| 2.6 | REQ-002 | C14 | T-17.1, T-17.2, T-17.4, T-17.5, T-17.8 | `packages/ai-core/src/harness/feature-list.test.ts`, `packages/ai-core/src/harness/progress-log.test.ts` | fd0a007, abfa7e6, 40c67ef |
| 2.7 | REQ-002 | C14, C18 | T-2.1, T-17.10 |  |  |
| 2.8 | REQ-002 | C14 | T-17.10 |  |  |
| 2.9 | REQ-002 | C14 | T-17.9, T-17.10, T-22.2 | `packages/ai-core/src/harness/export.test.ts` | 78853e9, 4bffd1d |
| 2.10 | REQ-002 | C13, C14 | T-1.3, T-16.1, T-16.2, T-16.4, T-16.5, T-17.3, T-17.5, T-17.7, T-17.10, T-24.2 | 型検査 (D), `packages/ai-core/src/sandbox/docker/engine.test.ts`, `packages/ai-core/src/sandbox/docker/tar.test.ts` | f6317a8, 4ebbc57 |
| 2.11 | REQ-002 | C14 | T-17.10 |  |  |
| 2.12 | REQ-002 | C13, C14, C20 | T-16.2, T-16.5, T-17.9, T-17.10, T-22.2, T-22.3 | `packages/ai-core/src/sandbox/docker/engine.test.ts`, `packages/ai-core/src/sandbox/docker/tar.test.ts`, `packages/ai-core/src/harness/export.test.ts` | 4ebbc57, 78853e9, 4bffd1d |
| 2.13 | REQ-002 | C13, C14 | T-16.6, T-17.10, T-22.2, T-24.2 |  |  |
| 2.14 | REQ-002 | C13, C16 | T-16.3, T-17.10, T-21.4 |  |  |
| 3.1 | REQ-003 | C15, C16 | T-18.1, T-18.3, T-18.8, T-21.2, T-21.5 | `packages/ai-core/src/evals/graders.test.ts` | b441548, 0f9c830 |
| 3.2 | REQ-003 | C15, C16 | T-21.1, T-21.2, T-21.6 |  |  |
| 3.3 | REQ-003 | C15 | T-18.1, T-21.6 | `packages/ai-core/src/evals/graders.test.ts` | b441548, 0f9c830 |
| 3.4 | REQ-003 | C15, C16 | T-18.1, T-21.2, T-21.3 | `packages/ai-core/src/evals/graders.test.ts` | b441548, 0f9c830 |
| 3.5 | REQ-003 | C15 | T-18.2, T-21.5 |  |  |
| 3.6 | REQ-003 | C15, C20 | T-18.5, T-21.7 |  |  |
| 3.7 | REQ-003 | C15, C18 | T-2.1, T-18.4, T-21.7 |  |  |
| 3.8 | REQ-003 | C16, C22 | T-1.1, T-1.3, T-21.3, T-21.4, T-21.5, T-23.2, T-24.3 | 憲章 1.3.0、`tech.md` (D) | 68a0f7c |
| 3.9 | REQ-003 | C16 | T-21.6, T-21.7, T-22.3, T-24.3 |  |  |
| 3.10 | REQ-003 | C15, C16 | T-18.3, T-18.4, T-18.5, T-21.5 |  |  |
| 3.11 | REQ-003 | C15, C16 | T-18.1, T-21.2 | `packages/ai-core/src/evals/graders.test.ts` | b441548, 0f9c830 |
| 3.12 | REQ-003 | C15, C16 | T-2.1, T-18.5, T-18.6, T-21.1, T-21.5, T-21.7, T-24.3 |  |  |
| 3.13 | REQ-003 | C15 | T-18.2, T-21.6 |  |  |
| 3.14 | REQ-003 | C15, C16 | T-18.6, T-21.7, T-22.3, T-24.3 |  |  |
| 3.15 | REQ-003 | C15, C16 | T-18.7, T-18.8, T-21.7, T-22.3 |  |  |
| 4.1 | REQ-004 | C6, C10, C11 | T-8.1, T-8.2, T-11.4, T-12.2, T-13.1, T-13.3, T-13.4 |  |  |
| 4.2 | REQ-004 | C5, C7, C12, C19 | T-7.1, T-7.4, T-9.1, T-15.1, T-15.2, T-15.6, T-20.3, T-20.6, T-20.7, T-20.12, T-23.1 | `packages/ai-core/src/safety/approval-policy.test.ts`, `apps/web/components/safety/ApprovalDialog.test.tsx`, `apps/web/components/safety/InjectionWarning.test.tsx`, `apps/web/components/agent/ToolPartView.test.tsx` | 6e24e6d, 637dd0c |
| 4.3 | REQ-004 | C7, C12, C19 | T-1.3, T-7.2, T-7.4, T-9.1, T-15.1, T-15.3, T-15.4, T-15.5, T-20.1, T-20.4, T-20.12 | `packages/ai-core/src/safety/approval-ledger.test.ts`, `apps/web/lib/server/sessions.test.ts`, `apps/web/lib/server/errors.test.ts` | 4c65703, 9e82593, b546704 |
| 4.4 | REQ-004 | C12, C19 | T-15.3, T-20.4, T-20.7, T-20.12 |  |  |
| 4.5 | REQ-004 | C7, C19 | T-2.1, T-7.2, T-7.4, T-15.1, T-15.4, T-20.1, T-20.2, T-20.4, T-20.5 | `packages/ai-core/src/safety/approval-ledger.test.ts`, `apps/web/lib/server/sessions.test.ts`, `apps/web/lib/server/errors.test.ts` | 4c65703, 9e82593, b546704 |
| 4.6 | REQ-004 | C6, C12 | T-8.2, T-15.2, T-20.3, T-20.7 |  |  |
| 4.7 | REQ-004 | C1, C2, C3, C6, C8 | T-3.1, T-4.2, T-6.2, T-8.1, T-8.3, T-8.4, T-10.2, T-12.2, T-13.1, T-13.3, T-19.1, T-19.2, T-20.8, T-20.13, T-25.1 |  |  |
| 4.8 | REQ-004 | C6, C7, C8 | T-4.2, T-7.1, T-7.4, T-8.2, T-8.3, T-8.4, T-9.1, T-10.2, T-12.2, T-15.2, T-19.1, T-19.2, T-20.8, T-20.13, T-23.1, T-25.1, T-25.2 | `packages/ai-core/src/safety/approval-policy.test.ts` | 6e24e6d |
| 4.9 | REQ-004 | C7, C19 | T-1.1, T-7.3, T-7.4, T-15.3, T-15.4, T-20.2, T-20.4, T-20.5 | 憲章 1.3.0、`tech.md` (D) | 68a0f7c |
| 4.10 | REQ-004 | C8, C19, C21 | T-4.1, T-4.2, T-8.3, T-19.1, T-19.2, T-20.3, T-20.6, T-20.7, T-20.8, T-20.9, T-20.10, T-24.4 | `packages/ai-core/src/safety/injection-patterns.test.ts`, `apps/web/components/safety/ApprovalDialog.test.tsx`, `apps/web/components/safety/InjectionWarning.test.tsx`, `apps/web/components/agent/ToolPartView.test.tsx` | c7b5880, 637dd0c |
| 4.11 | REQ-004 | C6, C9, C12, C19 | T-5.1, T-5.2, T-7.1, T-8.1, T-8.3, T-13.3, T-13.4, T-15.2, T-15.3, T-19.2, T-20.3, T-20.4, T-20.8, T-20.9 | `packages/ai-core/src/safety/sanitize.test.ts`, `packages/ai-core/src/safety/approval-policy.test.ts` | 344d938, e49a289, 6e24e6d, b33572f, 730b9a8 |
| 4.12 | REQ-004 | C7, C12, C19 | T-1.3, T-7.2, T-7.4, T-9.1, T-15.4, T-20.1, T-20.4 | `packages/ai-core/src/safety/approval-ledger.test.ts`, `apps/web/lib/server/sessions.test.ts`, `apps/web/lib/server/errors.test.ts` | 4c65703, 9e82593, b546704 |
| 4.13 | REQ-004 | C19 | T-15.6, T-20.3, T-20.4 |  |  |
| 4.14 | REQ-004 | C10 | T-12.1, T-12.2 |  |  |
| 4.15 | REQ-004 | C10, C11, C12 | T-1.3, T-11.1, T-12.3, T-13.1, T-13.2, T-13.3, T-13.4, T-15.2, T-20.2 | `packages/ai-core/src/rag/db/schema.db.test.ts`, `packages/ai-core/src/rag/db/client.pg.test.ts` | adf3f8a, 81e1045, 8bb9254 |
| 5.1 | REQ-005 | C5, C17 | T-9.2, T-14.3, T-14.4, T-14.5 |  |  |
| 5.2 | REQ-005 | C17 | T-14.3 |  |  |
| 5.3 | REQ-005 | C12, C17, C19 | T-1.2, T-1.3, T-14.2, T-14.4, T-15.2, T-15.5, T-20.11, T-24.4 | `pnpm why`、gate (D) | 04884f9 |
| 5.4 | REQ-005 | C17, C18 | T-1.1, T-2.1, T-14.1, T-14.3, T-24.4 | 憲章 1.3.0、`tech.md` (D) | 68a0f7c |
| 5.5 | REQ-005 | C17 | T-14.3, T-20.11 |  |  |
| 5.6 | REQ-005 | C17, C18 | T-2.1, T-2.2, T-14.2, T-20.11 |  |  |
| 6.1 | REQ-006 | C21 | T-24.1, T-24.5, T-24.6 | `scripts/check-docs.test.mjs` | 324f44f, 031b751, 95446c1 |
| 6.2 | REQ-006 | C21 | T-24.1, T-24.5 | `scripts/check-docs.test.mjs` | 324f44f, 031b751, 95446c1 |
| 6.3 | REQ-006 | C21 | T-24.1, T-24.5 | `scripts/check-docs.test.mjs` | 324f44f, 031b751, 95446c1 |
| 6.4 | REQ-006 | C21 | T-24.1, T-24.5 | `scripts/check-docs.test.mjs` | 324f44f, 031b751, 95446c1 |
| 6.5 | REQ-006 | C21 | T-24.1, T-24.5 | `scripts/check-docs.test.mjs` | 324f44f, 031b751, 95446c1 |

## Gaps

- 要件のないタスク: なし
- タスクのない要件: なし
- 設計の対応のない要件: なし
- テストのない要件: 第 1 波（12.1 を除く 18 タスク）まで記入した。空欄の行は後の波のタスクが埋める。記入済みの行も、後の波のタスクが残っていれば要件の充足はまだ途中である
- `(D)` は文書、型検査、コマンドの結果による確認
- 補足: 6.1〜6.5 と 4.10 の「解説ドキュメントに明記」は文書の要件で、構造は `docs:check`（T-24.1）が検査する。T-1.3（スパイク）、T-15.6・T-18.8（公開 API）、T-16.1（ポートの型）、T-21.1（パッケージの構成）は振る舞いを持たない準備のタスクで、要件の充足は後続のタスクのテストが証明する
