-- 送信元 IP とトークンごとの 401/403/404 の急増（エンドポイント探索・BOLA 探索）
-- 前提テーブル: access_logs(ts timestamptz, client_ip inet, token_id text, actor_role text,
--                           method text, path text, query text, status int, user_agent text)
-- 閾値は通常時の分布（p99 など）を見て調整すること
SELECT
    date_trunc('minute', ts) - (EXTRACT(minute FROM ts)::int % 5) * INTERVAL '1 minute' AS window_start,
    client_ip,
    coalesce(token_id, '-')                         AS token_id,
    count(*)                                        AS error_count,
    count(DISTINCT path)                            AS distinct_paths,
    (array_agg(DISTINCT path))[1:20]                AS sample_paths
FROM access_logs
WHERE status IN (401, 403, 404)
  AND ts >= now() - INTERVAL '1 hour'
GROUP BY 1, 2, 3
HAVING count(*) > 50
ORDER BY error_count DESC;
