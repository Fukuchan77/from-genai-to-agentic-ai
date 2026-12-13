# 01. 攻撃者視点の獲得 ―『サイバーセキュリティプログラミング 第2版』

原書は *Black Hat Python, 2nd Edition*（No Starch Press、2021年4月）です。目的は攻撃ツールを作ることではありません。**防御側が「何を前提に設計すべきか」を体感すること**です。

> ⚠ 第7〜10章（C2、トロイの木馬、持ち出し、権限昇格）の演習は、**自分が管理する隔離環境だけで**行ってください。社内の学習で扱う場合も、対象の範囲と許可を書面で明確にしてください。

## 原書の章構成と、防御側での読み方

| 章 | 原題 | 防御エンジニアとしての着眼点 |
|---|---|---|
| 2 | Basic Networking Tools（TCP クライアント・サーバ、netcat 代替、**TCP プロキシ**、Paramiko） | ZAP や Burp が通信を中継・改ざんする仕組み（MITM）を理解する。TLS の終端と証明書検証がなぜ必要かを実感する |
| 3 | Writing a Sniffer（**RAW ソケット**、IP/ICMP デコード） | 平文のプロトコルが見えることを確かめ、内部ネットワークでも mTLS が必要な理由を理解する |
| 4 | Owning the Network with Scapy | ARP スプーフィングの成立条件を知り、ネットワーク分離と 802.1X の意義を理解する |
| 5 | Web Hackery | ディレクトリ総当たりで非公開の管理画面や `.bak`・`.env` が見つかる過程を理解する（JPCERT のケース A に対応） |
| 6 | Extending Burp Proxy | 診断ツールを拡張し、業務ロジックに合わせたテストを作る |
| 7 | GitHub Command and Control | 正規の SaaS が C2 に悪用されるパターンを知り、外向き通信の監視と制限が必要な理由を理解する |
| 8 | Common Trojaning Tasks on Windows | EDR で検知すべき振る舞い（キーロガー、スクリーンショット取得）を知る |
| 9 | Fun with Exfiltration | DLP と外向き通信の監視の必要性を理解する |
| 10 | Windows Privilege Escalation | 実行ユーザーの権限がどう奪われるかを知り、最小権限とルートレスコンテナの意義を理解する |
| 11 | Offensive Forensics（Volatility） | 侵害を前提にした調査の手順を知る |

- 旧版の「第2章 ネットワークの基本／TCP プロキシ」「第3章 RAW ソケット」は、早期アクセス版の章題と一致しており、内容も正しいです。
- 第9章は「Fun with Exfiltration」です。初版の「Fun with Internet Explorer」と誤って掲載している販売サイトがあるので注意してください。
- 日本語版の章題は、本調査では照合できていません。

出典: https://nostarch.com/black-hat-python2E ／ https://www.oreilly.com/library/view/black-hat-python/9781098128906/

## 合わせて使うと効く教材

- **PortSwigger Web Security Academy**：無料で、ブラウザだけで演習できます。
- `labs/` の Juice Shop と crAPI を使えば、第5章の内容を自分の環境で安全に再現できます。
