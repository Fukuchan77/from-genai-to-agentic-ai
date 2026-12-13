/**
 * API 認可の実装パターン（TypeScript 版）。Python 版 examples/python-api/secure_api/authz.py と同じ仕様です。
 * 依存ゼロ。Node.js の型ストリップ（22.18 以降は既定で有効）でそのまま実行できるよう、
 * enum やパラメータプロパティなど「消去できない構文」は使っていません（tsconfig の erasableSyntaxOnly）。
 */

export class NotFound extends Error {}
export class Forbidden extends Error {}
export class BadRequest extends Error {}

export interface Principal {
  readonly userId: string;
  readonly tenantId: string;
  readonly roles: ReadonlySet<string>;
}

export interface Document {
  readonly docId: string;
  readonly ownerId: string;
  readonly tenantId: string;
  readonly title: string;
}

export interface User {
  readonly userId: string;
  readonly tenantId: string;
  readonly role: string;
}

export class UserRepository {
  readonly #users: Map<string, User>;

  constructor(users: readonly User[]) {
    this.#users = new Map(users.map((u) => [`${u.tenantId}\u0000${u.userId}`, u]));
  }

  /** ID だけでなくテナントを検索条件に含める（SQL なら WHERE id = :id AND tenant_id = :tenant）。 */
  findInTenant(userId: string, tenantId: string): User | undefined {
    return this.#users.get(`${tenantId}\u0000${userId}`);
  }
}

export class DocumentRepository {
  readonly #docs: Map<string, Document>;

  constructor(docs: readonly Document[]) {
    this.#docs = new Map(docs.map((d) => [d.docId, d]));
  }

  /** ID だけでなく、所有者とテナントを検索条件に含める（API1 BOLA）。 */
  findOwned(docId: string, ownerId: string, tenantId: string): Document | undefined {
    const doc = this.#docs.get(docId);
    if (!doc || doc.ownerId !== ownerId || doc.tenantId !== tenantId) return undefined;
    return doc;
  }
}

// API1 BOLA：存在しない場合と権限がない場合を区別させない
export function getDocument(repo: DocumentRepository, p: Principal, docId: string): Document {
  const doc = repo.findOwned(docId, p.userId, p.tenantId);
  if (!doc) throw new NotFound("document not found");
  return doc;
}

// API3 BOPLA：更新可能なフィールドの許可リスト
export const PROFILE_UPDATABLE_FIELDS: ReadonlySet<string> = new Set(["displayName", "email"]);

export function applyProfileUpdate(
  current: Readonly<Record<string, unknown>>,
  body: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const unknown = Object.keys(body).filter((k) => !PROFILE_UPDATABLE_FIELDS.has(k));
  if (unknown.length > 0) throw new BadRequest(`non-updatable fields: ${unknown.sort().join(",")}`);
  rejectOperatorInjection(body);
  return { ...current, ...body };
}

// API4：ページングの上限
export const MAX_PAGE_SIZE = 100;

export function clampLimit(requested: unknown, defaultValue = 20, maximum = MAX_PAGE_SIZE): number {
  if (requested === undefined || requested === null) return defaultValue;
  if (typeof requested !== "string" && typeof requested !== "number") throw new BadRequest("limit must be an integer");
  const value = Number(requested);
  if (!Number.isInteger(value)) throw new BadRequest("limit must be an integer");
  if (value < 1) throw new BadRequest("limit must be >= 1");
  return Math.min(value, maximum);
}

// NoSQL インジェクション（JPCERT-AT-2026-0030 ケース B）
export function rejectOperatorInjection(payload: Readonly<Record<string, unknown>>): void {
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      for (const [i, v] of value.entries()) walk(v, `${path}[${i}]`);
    } else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        if (k.startsWith("$") || k.includes(".")) throw new BadRequest(`operator-like key not allowed at ${path}.${k}`);
        walk(v, `${path}.${k}`);
      }
    }
  };
  for (const [key, value] of Object.entries(payload)) {
    // トップレベルのキー自体も検査する（{ $where: "..." } のようなスカラー値でも拒否）
    if (key.startsWith("$") || key.includes(".")) throw new BadRequest(`operator-like key not allowed at .${key}`);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      throw new BadRequest(`object value not allowed for scalar field: ${key}`);
    }
    walk(value, key);
  }
}

// API5 BFLA ＋ A10:2025：判定中の例外は拒否に倒す（fail-closed）
export function requiresRole<A extends unknown[], R>(
  required: readonly string[],
  fn: (p: Principal, ...args: A) => R,
): (p: Principal, ...args: A) => R {
  if (required.length === 0) throw new Error("requiresRole() needs at least one role");
  return (p: Principal, ...args: A): R => {
    let allowed = false;
    try {
      allowed = required.some((r) => p.roles.has(r));
    } catch {
      allowed = false;
    }
    if (!allowed) throw new Forbidden(`requires one of roles: ${[...required].sort().join(",")}`);
    return fn(p, ...args);
  };
}

/**
 * 管理者でも、自分のテナントのユーザーのロールしか変更できない（機能単位の BFLA に加えて、対象オブジェクトの認可）。
 * 別テナントのユーザーは「存在しない」のと区別させない（NotFound）。
 */
export const changeUserRole = requiresRole(
  ["admin"],
  (p: Principal, users: UserRepository, targetUserId: string, newRole: string) => {
    if (newRole !== "member" && newRole !== "admin") throw new BadRequest("unknown role");
    const target = users.findInTenant(targetUserId, p.tenantId);
    if (!target) throw new NotFound("user not found");
    return { userId: target.userId, role: newRole };
  },
);
