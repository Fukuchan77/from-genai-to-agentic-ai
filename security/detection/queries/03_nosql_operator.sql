-- クエリ文字列や JSON ボディに NoSQL の演算子が含まれるリクエスト（ケース B：NoSQL インジェクションによるブラインド探索）
-- URL エンコードされた $（%24）と、ブラケット記法（email[$ne]=）の両方を対象にする
SELECT ts, client_ip, token_id, method, path, left(query, 300) AS query_head, status
FROM access_logs
WHERE ts >= now() - INTERVAL '24 hours'
  AND (
        query ~* '(\$|%24)(ne|gt|gte|lt|lte|regex|where|exists|in|nin|or|and|expr)\b'
     OR query ~* '\[(\$|%24)[a-z]+\]'
  )
ORDER BY ts DESC;
