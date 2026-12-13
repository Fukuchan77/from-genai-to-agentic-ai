import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyProfileUpdate,
  BadRequest,
  changeUserRole,
  clampLimit,
  DocumentRepository,
  Forbidden,
  getDocument,
  MAX_PAGE_SIZE,
  NotFound,
  type Principal,
  rejectOperatorInjection,
  requiresRole,
  UserRepository,
} from "../src/authz.ts";

const alice: Principal = { userId: "u1001", tenantId: "t1", roles: new Set(["member"]) };
const otherTenant: Principal = { userId: "u1001", tenantId: "t2", roles: new Set(["member"]) };
const admin: Principal = { userId: "u9000", tenantId: "t1", roles: new Set(["admin"]) };

const users = (): UserRepository =>
  new UserRepository([
    { userId: "u1002", tenantId: "t1", role: "member" },
    { userId: "u2001", tenantId: "t2", role: "member" },
  ]);

const repo = (): DocumentRepository =>
  new DocumentRepository([
    { docId: "8971", ownerId: "u1001", tenantId: "t1", title: "alice secret" },
    { docId: "8972", ownerId: "u1002", tenantId: "t1", title: "bob secret" },
  ]);

describe("API1 BOLA", () => {
  it("owner can read", () => assert.equal(getDocument(repo(), alice, "8971").title, "alice secret"));
  it("ID tampering returns NotFound", () => assert.throws(() => getDocument(repo(), alice, "8972"), NotFound));
  it("same user id in another tenant is denied", () =>
    assert.throws(() => getDocument(repo(), otherTenant, "8971"), NotFound));
});

describe("API3 BOPLA", () => {
  it("updates allowed fields", () =>
    assert.deepEqual(applyProfileUpdate({ displayName: "a", role: "member" }, { displayName: "b" }), {
      displayName: "b",
      role: "member",
    }));
  it("rejects role escalation", () =>
    assert.throws(() => applyProfileUpdate({ role: "member" }, { role: "admin" }), BadRequest));
  it("rejects __proto__ style keys too", () =>
    assert.throws(() => applyProfileUpdate({}, JSON.parse('{"__proto__": {"isAdmin": true}}')), BadRequest));
});

describe("NoSQL injection", () => {
  it("rejects operator objects", () =>
    assert.throws(() => rejectOperatorInjection({ email: { $ne: null } }), BadRequest));
  it("rejects nested operator keys", () =>
    assert.throws(() => rejectOperatorInjection({ tags: [{ $regex: ".*" }] }), BadRequest));
  it("rejects a top-level operator key with a scalar value", () =>
    assert.throws(() => rejectOperatorInjection({ $where: "this.password == 'x'" }), BadRequest));
  it("rejects a top-level operator key with an array value", () =>
    assert.throws(() => rejectOperatorInjection({ $in: [1, 2] }), BadRequest));
  it("rejects a top-level dotted key", () =>
    assert.throws(() => rejectOperatorInjection({ "profile.role": "admin" }), BadRequest));
  it("accepts plain values", () =>
    assert.doesNotThrow(() => rejectOperatorInjection({ email: "a@example.com", tags: ["x"] })));
});

describe("API4 paging", () => {
  it("defaults", () => assert.equal(clampLimit(undefined), 20));
  it("caps huge limits", () => assert.equal(clampLimit("1000000"), MAX_PAGE_SIZE));
  for (const bad of ["abc", 0, -5, 1.5, { $gt: 0 }]) {
    it(`rejects ${JSON.stringify(bad)}`, () => assert.throws(() => clampLimit(bad), BadRequest));
  }
});

describe("API5 BFLA / fail-closed", () => {
  it("member cannot change roles", () =>
    assert.throws(() => changeUserRole(alice, users(), "u1002", "admin"), Forbidden));
  it("admin can change roles", () => assert.equal(changeUserRole(admin, users(), "u1002", "admin").role, "admin"));
  it("another tenant's user is indistinguishable from a missing one", () => {
    const messageOf = (id: string): string => {
      try {
        changeUserRole(admin, users(), id, "admin");
      } catch (e) {
        assert.ok(e instanceof NotFound);
        return e.message;
      }
      return assert.fail("expected NotFound");
    };
    assert.equal(messageOf("u2001"), messageOf("u7777"));
  });
  it("denies when the role check throws", () => {
    const broken = {
      userId: "x",
      tenantId: "t1",
      get roles(): ReadonlySet<string> {
        throw new Error("identity provider unavailable");
      },
    } satisfies Principal;
    assert.throws(() => changeUserRole(broken, users(), "u1002", "admin"), Forbidden);
  });
  it("empty role declaration is a programming error", () => assert.throws(() => requiresRole([], () => 1)));
});
