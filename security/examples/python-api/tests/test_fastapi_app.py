"""HTTP 境界のテスト。TestClient（httpx2 が必要）は使わず、ASGI を標準ライブラリだけで直接呼び出す。"""

import asyncio
import json
import unittest
from typing import Any
from urllib.parse import unquote

from secure_api.fastapi_app import app


def call(method: str, path: str, *, token: str | None, body: dict[str, Any] | None = None) -> tuple[int, Any]:
    """ASGI アプリを 1 回呼び出して (status, JSON) を返す。path は URL エンコード済みの値を渡す。"""
    raw_path, _, query = path.partition("?")
    payload = json.dumps(body).encode() if body is not None else b""
    headers = [(b"content-type", b"application/json"), (b"host", b"testserver")]
    if token:
        headers.append((b"authorization", f"Bearer {token}".encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": unquote(raw_path),  # サーバと同じ: デコード後のパス
        "raw_path": raw_path.encode(),
        "query_string": query.encode(),
        "headers": headers,
        "client": ("127.0.0.1", 1234),
        "server": ("testserver", 80),
    }
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": payload, "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    asyncio.run(app(scope, receive, send))  # type: ignore[arg-type]
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    data = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return status, json.loads(data) if data else None


# デモ用の資格情報（fastapi_app.py の表と同じ）。リテラルを引数の既定値にしないよう、辞書に置く
CREDENTIALS = {"admin": "admin-token", "member": "alice-token"}


class AdminRoleRouteTest(unittest.TestCase):
    def put_role(self, user_id: str, *, actor: str = "admin") -> int:
        return call("PUT", f"/api/admin/users/{user_id}/role", token=CREDENTIALS[actor], body={"role": "admin"})[0]

    def test_same_tenant_user_reaches_the_handler(self) -> None:
        self.assertEqual(self.put_role("u1002"), 200)

    def test_other_tenant_and_missing_user_are_both_404(self) -> None:
        self.assertEqual(self.put_role("u2001"), 404)  # 別テナントのユーザー
        self.assertEqual(self.put_role("u7777"), 404)  # 存在しないユーザー

    def test_member_is_forbidden(self) -> None:
        self.assertEqual(self.put_role("u1002", actor="member"), 403)

    def test_malformed_ids_are_rejected_before_the_handler(self) -> None:
        for bad in ("u1002%0A", "u1002%0AFAKE", "abc", "u", "%24where"):
            with self.subTest(user_id=bad):
                self.assertEqual(self.put_role(bad), 422)


if __name__ == "__main__":
    unittest.main()
