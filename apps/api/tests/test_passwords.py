"""Password policy and argon2id hashing (SPEC §5.7)."""

import pytest
from vtc_api.passwords import check_password, hasher


@pytest.mark.parametrize(
    ("password", "problem"),
    [
        ("short-pw-11", "at least 12"),
        ("x" * 129, "at most 128"),
        ("Password1234", "too common"),
        ("ops@vtc.test", "email"),
        ("OPS@VTC.TEST", "email"),
    ],
)
def test_policy_rejects(password: str, problem: str) -> None:
    with pytest.raises(ValueError, match=problem):
        check_password(password, "ops@vtc.test")


@pytest.mark.parametrize("password", ["a" * 4 + "-correct-horse", "x" * 128])
def test_policy_accepts(password: str) -> None:
    check_password(password, "ops@vtc.test")


def test_hash_is_argon2id_and_verifies() -> None:
    digest = hasher.hash("long enough passphrase")
    assert digest.startswith("$argon2id$")
    assert hasher.verify(digest, "long enough passphrase")
