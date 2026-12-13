-- 管理者以外による権限変更・アカウント作成 API の呼び出し（JPCERT-AT-2026-0030 ケース B / API5 BFLA）
-- 成功（2xx）していれば即時対応、失敗（403）の連続なら探索の兆候
SELECT ts, client_ip, token_id, actor_role, method, path, status, user_agent
FROM access_logs
WHERE method IN ('POST', 'PUT', 'PATCH', 'DELETE')
  AND (
        path ~* '/(role|roles|permissions?|privileges?)(/|$)'
     OR path ~* '/admin/users'
     OR path ~* '/(users|accounts)(/|$)' AND method = 'POST'
  )
  AND coalesce(actor_role, '') <> 'admin'
  AND ts >= now() - INTERVAL '24 hours'
ORDER BY (status BETWEEN 200 AND 299) DESC, ts DESC;
