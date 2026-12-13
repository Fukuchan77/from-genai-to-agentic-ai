-- 1つのトークンが短時間に多数の異なるオブジェクト ID にアクセスする（BOLA による大量取得）
-- /api/<resource>/<id> 形式を想定。成功応答が多いほど危険度が高い
WITH hits AS (
    SELECT
        token_id,
        client_ip,
        substring(path FROM '^/api/(?:v[0-9]+/)?([a-z_-]+)/')         AS resource,
        substring(path FROM '^/api/(?:v[0-9]+/)?[a-z_-]+/([^/?]+)')     AS object_id,
        status
    FROM access_logs
    WHERE ts >= now() - INTERVAL '10 minutes'
      AND method = 'GET'
      AND token_id IS NOT NULL
)
SELECT token_id, client_ip, resource,
       count(DISTINCT object_id)                                AS distinct_objects,
       count(*) FILTER (WHERE status BETWEEN 200 AND 299)       AS ok_count,
       count(*) FILTER (WHERE status IN (403, 404))             AS denied_count
FROM hits
WHERE object_id IS NOT NULL
GROUP BY token_id, client_ip, resource
HAVING count(DISTINCT object_id) > 100
ORDER BY ok_count DESC, distinct_objects DESC;
