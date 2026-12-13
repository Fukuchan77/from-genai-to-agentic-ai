import unittest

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
    apply_profile_update,
    change_user_role,
    clamp_limit,
    get_document,
    reject_operator_injection,
    requires_role,
)

ALICE = Principal(user_id="u1001", tenant_id="t1", roles=frozenset({"member"}))
BOB = Principal(user_id="u1002", tenant_id="t1", roles=frozenset({"member"}))
MALLORY_OTHER_TENANT = Principal(user_id="u1001", tenant_id="t2", roles=frozenset({"member"}))
ADMIN = Principal(user_id="u9000", tenant_id="t1", roles=frozenset({"admin"}))


def users() -> UserRepository:
    return UserRepository([User("u1002", "t1"), User("u2001", "t2")])


def repo() -> DocumentRepository:
    return DocumentRepository(
        [
            Document("8971", owner_id="u1001", tenant_id="t1", title="alice secret"),
            Document("8972", owner_id="u1002", tenant_id="t1", title="bob secret"),
        ]
    )


class BolaTest(unittest.TestCase):
    def test_owner_can_read(self) -> None:
        self.assertEqual(get_document(repo(), ALICE, "8971").title, "alice secret")

    def test_id_tampering_returns_not_found(self) -> None:
        # /api/documents/8971 -> 8972 に書き換えても他人の文書は取れない
        with self.assertRaises(NotFound):
            get_document(repo(), ALICE, "8972")

    def test_same_user_id_in_other_tenant_is_denied(self) -> None:
        with self.assertRaises(NotFound):
            get_document(repo(), MALLORY_OTHER_TENANT, "8971")

    def test_missing_and_forbidden_are_indistinguishable(self) -> None:
        with self.assertRaises(NotFound) as missing:
            get_document(repo(), BOB, "does-not-exist")
        with self.assertRaises(NotFound) as forbidden:
            get_document(repo(), BOB, "8971")
        self.assertEqual(str(missing.exception), str(forbidden.exception))


class BoplaTest(unittest.TestCase):
    def test_allowed_fields_are_updated(self) -> None:
        out = apply_profile_update({"display_name": "a", "role": "member"}, {"display_name": "b"})
        self.assertEqual(out, {"display_name": "b", "role": "member"})

    def test_role_escalation_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            apply_profile_update({"role": "member"}, {"display_name": "x", "role": "admin"})

    def test_is_admin_flag_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            apply_profile_update({}, {"is_admin": True})


class NoSqlInjectionTest(unittest.TestCase):
    def test_operator_object_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            reject_operator_injection({"email": {"$ne": None}})

    def test_nested_operator_key_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            reject_operator_injection({"tags": [{"$regex": ".*"}]})

    def test_top_level_operator_key_with_scalar_value_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            reject_operator_injection({"$where": "this.password == 'x'"})

    def test_top_level_operator_key_with_list_value_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            reject_operator_injection({"$or": [{"a": 1}]})

    def test_top_level_dotted_key_is_rejected(self) -> None:
        with self.assertRaises(BadRequest):
            reject_operator_injection({"profile.role": "admin"})

    def test_plain_values_pass(self) -> None:
        reject_operator_injection({"email": "a@example.com", "tags": ["x", "y"]})


class PagingTest(unittest.TestCase):
    def test_default(self) -> None:
        self.assertEqual(clamp_limit(None), 20)

    def test_huge_limit_is_capped(self) -> None:
        self.assertEqual(clamp_limit("1000000"), MAX_PAGE_SIZE)

    def test_invalid_values(self) -> None:
        for bad in ("abc", 0, -5, {"$gt": 0}):
            with self.subTest(bad=bad), self.assertRaises(BadRequest):
                clamp_limit(bad)


class BflaTest(unittest.TestCase):
    def test_member_cannot_call_admin_function(self) -> None:
        with self.assertRaises(Forbidden):
            change_user_role(ALICE, users(), "u1002", "admin")

    def test_admin_can_call(self) -> None:
        self.assertEqual(change_user_role(ADMIN, users(), "u1002", "admin")["role"], "admin")

    def test_admin_cannot_change_role_in_other_tenant(self) -> None:
        # u2001 は存在するが t2 のユーザー。t1 の管理者からは「存在しない」のと区別できない
        with self.assertRaises(NotFound) as other_tenant:
            change_user_role(ADMIN, users(), "u2001", "admin")
        with self.assertRaises(NotFound) as missing:
            change_user_role(ADMIN, users(), "u7777", "admin")
        self.assertEqual(str(other_tenant.exception), str(missing.exception))

    def test_log_line_escapes_control_characters(self) -> None:
        hostile = UserRepository([User("u1002\nFAKE level=ERROR", "t1")])
        with self.assertLogs("secure_api.authz", level="INFO") as captured:
            change_user_role(ADMIN, hostile, "u1002\nFAKE level=ERROR", "member")
        self.assertNotIn("\n", captured.records[0].getMessage())

    def test_fail_closed_when_check_raises(self) -> None:
        class Broken:
            user_id = "x"

            @property
            def roles(self):  # type: ignore[no-untyped-def]
                raise RuntimeError("identity provider unavailable")

        with self.assertRaises(Forbidden):
            change_user_role(Broken(), users(), "u1002", "admin")  # type: ignore[arg-type]

    def test_empty_role_declaration_is_a_programming_error(self) -> None:
        with self.assertRaises(ValueError):
            requires_role()


if __name__ == "__main__":
    unittest.main()
