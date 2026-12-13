"""FastAPI への組み込み例（任意。実行するには pyproject.toml の依存が必要です）。

    mise run setup:py   # uv sync --locked
    mise run dev:py     # uvicorn を 127.0.0.1:8888 で起動

ポイント:
- リクエストのスキーマは extra="forbid" にして、未知のフィールド（role、is_admin など）を 422 で拒否する（API3）
- 型を str などに固定し、{"$ne": null} のようなオブジェクトの混入を型レベルで防ぐ（NoSQLi）
- 認可は authz.py の純粋関数に集約し、ルートハンドラでは呼び出すだけにする
- OpenAPI 定義（/openapi.json）を ZAP の API スキャンに渡せる（docs/05）
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from secure_api.authz import (
    MAX_PAGE_SIZE,
    BadRequest,
    Document,
    DocumentRepository,
    Forbidden,
    NotFound,
    Principal,
    User,
    UserRepository,
    change_user_role,
    get_document,
)

# 本番では対話型ドキュメントを公開しない。/openapi.json も ZAP の API スキャン用に公開しているだけなので、
# 本番では openapi_url=None にするか、認証の内側に置く
app = FastAPI(title="secure-api-example", docs_url=None, redoc_url=None)

_repo = DocumentRepository(
    [Document("8971", "u1001", "t1", "alice secret"), Document("8972", "u1002", "t1", "bob secret")]
)

_users = UserRepository([User("u1001", "t1"), User("u1002", "t1"), User("u2001", "t2")])

# デモ用のトークン表。実際には JWT を検証する（alg を固定し、iss/aud/exp を検証する。RFC 8725）
_TOKENS = {
    "alice-token": Principal("u1001", "t1", frozenset({"member"})),
    "admin-token": Principal("u9000", "t1", frozenset({"admin"})),
}


def current_principal(authorization: Annotated[str | None, Header()] = None) -> Principal:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="unauthorized")
    principal = _TOKENS.get(authorization.removeprefix("Bearer "))
    if principal is None:
        raise HTTPException(status_code=401, detail="unauthorized")
    return principal


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")  # 許可リスト外のフィールドは 422

    display_name: str | None = Field(default=None, max_length=64)
    email: EmailStr | None = None


class RoleChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: str = Field(pattern="^(member|admin)$")


@app.get("/api/documents/{doc_id}")
def read_document(doc_id: str, principal: Annotated[Principal, Depends(current_principal)]) -> dict[str, str]:
    try:
        doc = get_document(_repo, principal, doc_id)
    except NotFound:
        raise HTTPException(status_code=404, detail="not found") from None
    return {"id": doc.doc_id, "title": doc.title}


@app.get("/api/documents")
def list_documents(
    principal: Annotated[Principal, Depends(current_principal)],
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[dict[str, str]]:
    docs = _repo.list_owned(owner_id=principal.user_id, tenant_id=principal.tenant_id, limit=limit, offset=offset)
    return [{"id": d.doc_id, "title": d.title} for d in docs]


@app.patch("/api/me")
def update_me(body: ProfileUpdate, principal: Annotated[Principal, Depends(current_principal)]) -> dict[str, str]:
    return {"user_id": principal.user_id, **body.model_dump(exclude_none=True)}


@app.put("/api/admin/users/{user_id}/role")
def put_role(
    # 許可する文字を絞る（改行などの制御文字をログやストアに渡さない）
    user_id: Annotated[str, Path(pattern=r"^u[0-9]+$")],
    body: RoleChange,
    principal: Annotated[Principal, Depends(current_principal)],
) -> dict[str, str]:
    try:
        return change_user_role(principal, _users, user_id, body.role)
    except Forbidden:
        raise HTTPException(status_code=403, detail="forbidden") from None
    except NotFound:
        raise HTTPException(status_code=404, detail="not found") from None
    except BadRequest:
        raise HTTPException(status_code=400, detail="bad request") from None
