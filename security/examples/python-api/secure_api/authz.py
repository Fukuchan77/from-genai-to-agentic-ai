"""API 認可の実装パターン（OWASP API Security Top 10:2023 / OWASP Top 10:2025 A01・A10）。

フレームワークに依存しない純粋なロジックとして実装しているため、標準ライブラリだけでテストできます。
FastAPI への組み込み例は fastapi_app.py を参照してください。

対応する脆弱性:
- API1  BOLA  : get_document() で所有者（またはテナント）を必ず検索条件に含める
- API3  BOPLA : apply_profile_update() で更新可能なフィールドを許可リストで制限する
- API4        : clamp_limit() でページングの上限を強制する
- API5  BFLA  : requires_role() で関数単位にロールを宣言する（デフォルトは拒否）
- A10:2025    : 認可判定で例外が起きたら必ず拒否する（fail-closed）
- NoSQLi      : reject_operator_injection() で演算子オブジェクトの混入を拒否する
- API1/API5   : change_user_role() で対象ユーザーをテナントで絞って取得する（テナント横断の権限変更を防ぐ）
"""

from __future__ import annotations

import functools
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, TypeVar

log = logging.getLogger("secure_api.authz")

F = TypeVar("F", bound=Callable[..., Any])


# ---------------------------------------------------------------------------
# エラー型：外部へは「見つからない」「禁止」以上の情報を出さない
# ---------------------------------------------------------------------------
class NotFound(Exception):
    """存在しない場合と、権限がない場合を区別させない（ID の列挙対策）。"""


class Forbidden(Exception):
    """機能レベルの権限不足。"""


class BadRequest(Exception):
    """入力が仕様に違反している。"""


# ---------------------------------------------------------------------------
# ドメイン
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class Principal:
    user_id: str
    tenant_id: str
    roles: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True)
class Document:
    doc_id: str
    owner_id: str
    tenant_id: str
    title: str


@dataclass(frozen=True)
class User:
    user_id: str
    tenant_id: str
    role: str = "member"


class UserRepository:
    """デモ用のインメモリ実装。実際の DB でも「テナントで絞り込む」ことは同じです。"""

    def __init__(self, users: list[User]) -> None:
        self._users = {(u.tenant_id, u.user_id): u for u in users}

    def find_in_tenant(self, user_id: str, *, tenant_id: str) -> User | None:
        # SQL なら: SELECT ... FROM users WHERE id = :id AND tenant_id = :tenant
        return self._users.get((tenant_id, user_id))


class DocumentRepository:
    """デモ用のインメモリ実装。実際の DB でも「所有者で絞り込む」ことは同じです。"""

    def __init__(self, docs: list[Document]) -> None:
        self._docs = {d.doc_id: d for d in docs}

    def find_owned(self, doc_id: str, *, owner_id: str, tenant_id: str) -> Document | None:
        # ID だけでなく、所有者とテナントを検索条件に含める。
        # SQL なら: SELECT ... WHERE id = :id AND owner_id = :owner AND tenant_id = :tenant
        doc = self._docs.get(doc_id)
        if doc is None or doc.owner_id != owner_id or doc.tenant_id != tenant_id:
            return None
        return doc

    def list_owned(self, *, owner_id: str, tenant_id: str, limit: int, offset: int = 0) -> list[Document]:
        owned = [d for d in self._docs.values() if d.owner_id == owner_id and d.tenant_id == tenant_id]
        return owned[offset : offset + limit]


# ---------------------------------------------------------------------------
# API1 BOLA
# ---------------------------------------------------------------------------
def get_document(repo: DocumentRepository, principal: Principal, doc_id: str) -> Document:
    doc = repo.find_owned(doc_id, owner_id=principal.user_id, tenant_id=principal.tenant_id)
    if doc is None:
        # 403 ではなく 404 にして、他人のリソースが存在するかどうかを推測させない
        raise NotFound("document not found")
    return doc


# ---------------------------------------------------------------------------
# API3 BOPLA（マスアサインメント）
# ---------------------------------------------------------------------------
PROFILE_UPDATABLE_FIELDS: frozenset[str] = frozenset({"display_name", "email"})


def apply_profile_update(current: Mapping[str, Any], body: Mapping[str, Any]) -> dict[str, Any]:
    """許可リストにないフィールドは黙って捨てずに 400 で拒否する（攻撃の兆候として記録できるようにするため）。"""
    unknown = set(body) - PROFILE_UPDATABLE_FIELDS
    if unknown:
        log.warning("rejected non-updatable fields: %s", sorted(unknown))
        raise BadRequest(f"non-updatable fields: {sorted(unknown)}")
    reject_operator_injection(body)
    updated = dict(current)
    updated.update(body)
    return updated


# ---------------------------------------------------------------------------
# API4 リソース消費
# ---------------------------------------------------------------------------
MAX_PAGE_SIZE = 100


def clamp_limit(requested: Any, *, default: int = 20, maximum: int = MAX_PAGE_SIZE) -> int:
    if requested is None:
        return default
    try:
        value = int(requested)
    except (TypeError, ValueError) as exc:
        raise BadRequest("limit must be an integer") from exc
    if value < 1:
        raise BadRequest("limit must be >= 1")
    return min(value, maximum)


# ---------------------------------------------------------------------------
# NoSQL インジェクション（JPCERT-AT-2026-0030 ケース B）
# ---------------------------------------------------------------------------
def reject_operator_injection(payload: Mapping[str, Any]) -> None:
    """文字列や数値を期待する箇所に、{"$ne": null} のようなオブジェクトや "$" で始まるキーが来たら拒否する。"""

    def check_key(key: Any, path: str) -> None:
        if isinstance(key, str) and (key.startswith("$") or "." in key):
            raise BadRequest(f"operator-like key not allowed at {path}.{key}")

    def walk(value: Any, path: str) -> None:
        if isinstance(value, Mapping):
            for k, v in value.items():
                check_key(k, path)
                walk(v, f"{path}.{k}")
        elif isinstance(value, (list, tuple)):
            for i, v in enumerate(value):
                walk(v, f"{path}[{i}]")

    for key, value in payload.items():
        check_key(key, "")  # トップレベルのキー自体も検査する（{"$where": "..."} のようなスカラー値でも拒否）
        if isinstance(value, Mapping):
            raise BadRequest(f"object value not allowed for scalar field: {key}")
        walk(value, key)


# ---------------------------------------------------------------------------
# API5 BFLA ＋ A10:2025（fail-closed）
# ---------------------------------------------------------------------------
def requires_role(*required: str) -> Callable[[F], F]:
    """関数の第1引数に Principal を受け取る前提のデコレータ。"""
    if not required:
        raise ValueError("requires_role() needs at least one role")  # 宣言漏れによる「全員許可」を防ぐ

    def decorator(func: F) -> F:
        @functools.wraps(func)
        def wrapper(principal: Principal, *args: Any, **kwargs: Any) -> Any:
            try:
                allowed = bool(principal.roles & set(required))
            except Exception:  # 判定中の例外は「拒否」に倒す（log.exception で記録するため BLE001 には当たらない）
                log.exception("authorization check failed; denying")
                allowed = False
            if not allowed:
                raise Forbidden(f"requires one of roles: {sorted(required)}")
            return func(principal, *args, **kwargs)

        return wrapper  # type: ignore[return-value]

    return decorator


@requires_role("admin")
def change_user_role(principal: Principal, users: UserRepository, target_user_id: str, new_role: str) -> dict[str, str]:
    """管理者でも、自分のテナントのユーザーのロールしか変更できない。

    機能単位の認可（BFLA。requires_role）に加えて、対象オブジェクトの認可（BOLA）を行う。
    別テナントのユーザーは「存在しない」のと区別させない（NotFound）。
    """
    if new_role not in {"member", "admin"}:
        raise BadRequest("unknown role")
    target = users.find_in_tenant(target_user_id, tenant_id=principal.tenant_id)
    if target is None:
        raise NotFound("user not found")
    # %r で出力し、ID に改行などが含まれてもログを偽造させない（CWE-117）
    log.info("role change by=%r target=%r role=%r", principal.user_id, target.user_id, new_role)
    return {"user_id": target.user_id, "role": new_role}
