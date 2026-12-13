# F4. ID と認証：NIST SP 800-63-4 と フィッシング耐性 MFA

侵入の多くは「正規の ID を使ったログイン」から始まります。認証は、基本対策の中でも **費用に対する効果が最も大きい** 領域です。

## 1. NIST SP 800-63-4（Digital Identity Guidelines）

- 公開：2025-07-31（2025-08-01 告知）。SP 800-63-3（2017年、2020年更新）を置き換えました。
- 4つの文書で構成されます。

| 文書 | 題名 | 内容 |
|---|---|---|
| SP 800-63-4 | Digital Identity Guidelines | 全体の枠組みとリスク管理 |
| SP 800-63A-4 | Identity Proofing and Enrollment | 身元確認と登録。3つの身元保証レベル（IAL） |
| SP 800-63B-4 | Authentication and Authenticator Management | 認証と認証器の管理。3つの認証保証レベル（AAL） |
| SP 800-63C-4 | Federation and Assertions | フェデレーション（SSO）とアサーション |

- 2026-10-06 に、実装を支援する [Implementation Resource Hub](https://pages.nist.gov/800-63-4-Implementation-Resources/) が公開されています。

### パスワードの現行ルール（SP 800-63B-4 §3.1.1.2）

| 項目 | 要件 |
|---|---|
| 最小長 | **単独の認証要素として使う場合は15文字以上**。MFA の一部として使う場合のみ短くしてよいが、8文字以上 |
| 最大長 | 少なくとも64文字まで許可すべき（SHOULD） |
| 文字種の組み合わせルール | **課してはならない**（SHALL NOT） |
| 定期的な変更 | **求めてはならない**（SHALL NOT）。ただし侵害の証拠があれば変更を強制する |
| ブロックリスト | 設定・変更時に、よく使われる・推測しやすい・漏えい済みのパスワードの一覧と照合する（SHALL）。拒否したら理由を示す |

> 「英大文字・小文字・数字・記号を混ぜて90日ごとに変更」という古いルールは、現行の NIST の指針では **禁止** されています。NCSC-UK も、覚えやすく長いパスワード（[3つのランダムな単語](https://www.ncsc.gov.uk/collection/top-tips-for-staying-secure-online/three-random-words)）とパスワードマネージャーの利用を勧めています。

### 認証保証レベル（AAL）と フィッシング耐性

| レベル | 要件の要点 |
|---|---|
| AAL1 | 単一要素でもよい |
| AAL2 | 2要素が必要。**検証者は少なくとも1つのフィッシング耐性のある認証方法を提供しなければならない**（SHALL）。利用を促すべき（SHOULD） |
| AAL3 | **秘密鍵をエクスポートできない暗号認証器** によるフィッシング耐性のある認証。公開鍵暗号を使う。再認証は最長12時間、無操作は15分以内が目安 |

### 同期型の認証器（パスキー）

- SP 800-63-4 は **同期型の認証器（synced passkeys）** を正式に扱うようになりました（付録 B）。
- 正しく構成された同期型パスキーは、作成したドメインでしか使えないため **フィッシング耐性があり、AAL2 まで使えます**。同期先（クラウドのアカウント）へのアクセスは AAL2 相当の MFA で保護する必要があります。
- 秘密鍵がエクスポート可能になるため、**同期型パスキーは AAL3 には使えません**。管理者アカウントなど最も重要な ID には、デバイスに紐づくセキュリティキーなどを使います。

## 2. CISA：フィッシング耐性 MFA

- CISA はファクトシート [Implementing Phishing-Resistant MFA](https://www.cisa.gov/sites/default/files/publications/fact-sheet-implementing-phishing-resistant-mfa-508c.pdf)（2022-10）で、**FIDO2/WebAuthn** と **PKI ベース**（スマートカードなど）の2方式を「フィッシング耐性あり」としています。
- SMS や音声通話の OTP、プッシュ通知の承認だけの MFA は、**中間者型フィッシング（AiTM）や MFA 疲労攻撃に弱い** ため、移行期の手段と位置づけています。プッシュ通知を使う場合は **番号照合（number matching）** を有効にします。
- CPG 2.0 と Cyber Essentials（Danzell）でも、MFA は最優先の目標です（[F3](F3-baseline-controls.md)）。

## 3. アクセス制御の原則

| 原則 | 内容 | 本リポジトリの実装例 |
|---|---|---|
| 最小権限 | 業務に必要な権限だけを与える | `examples/` の BFLA 対策（管理 API は管理者ロールのみ） |
| 職務分掌 | 申請と承認を同じ人にさせない | – |
| 特権の分離 | 管理者用アカウントを日常用と分ける。管理は専用の端末・経路から（ANSSI 衛生ガイド VI 章） | `config/nginx` の管理系ロケーション制限 |
| デフォルト拒否 | 明示的に許可されたものだけ通す | `examples/` の「例外時は拒否（fail-closed）」 |
| 定期的な棚卸し | 退職者・異動者・使われていない API キーを削除する | docs/00 の Salesloft Drift 事例（SaaS 連携トークン） |

## 確認問題

1. SP 800-63B-4 で、MFA の一部として使うパスワードの最小長は何文字ですか。単独で使う場合はどうですか。
2. 同期型パスキーが AAL3 に使えない理由を説明してください。
3. SMS の OTP が「フィッシング耐性なし」とされるのはなぜですか。AiTM 攻撃の流れを使って説明してください。

## 出典

- NIST SP 800-63-4：<https://csrc.nist.gov/pubs/sp/800/63/4/final> ／ Web 版：<https://pages.nist.gov/800-63-4/>
- NIST SP 800-63B-4（Web 版）：<https://pages.nist.gov/800-63-4/sp800-63b.html>
- NIST SP 800-63B-4 付録 B（Syncable Authenticators）：<https://pages.nist.gov/800-63-4/sp800-63b/syncable/>
- NIST「NIST Revises Digital Identity Guidelines」（2025-08-01）：<https://csrc.nist.gov/news/2025/nist-revises-digitial-identity-guidelines-sp-800-6>
- CISA Implementing Phishing-Resistant MFA：<https://www.cisa.gov/sites/default/files/publications/fact-sheet-implementing-phishing-resistant-mfa-508c.pdf>
- NCSC-UK Three random words：<https://www.ncsc.gov.uk/collection/top-tips-for-staying-secure-online/three-random-words>
- ANSSI 衛生ガイド：<https://messervices.cyber.gouv.fr/guides/en-guideline-healthy-information-system-42-measures>
