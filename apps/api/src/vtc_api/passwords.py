"""Password hashing (argon2id) and policy for local accounts (SPEC §5.7)."""

from argon2 import PasswordHasher

MIN_LENGTH = 12
MAX_LENGTH = 128
# argon2-cffi defaults = RFC 9106 low-memory profile: argon2id, t=3, m=64 MiB, p=4.
hasher = PasswordHasher()

# shortcut: small bundled list (lowercase, mostly >= MIN_LENGTH since shorter ones fail anyway),
# swap for a breached-password corpus check if a policy audit asks for it.
COMMON_PASSWORDS = frozenset(
    """
    123456789012 1234567890123 12345678901234 123456789012345 1234567890qwe 0987654321qw
    000000000000 111111111111 123123123123 121212121212 987654321098 147258369147
    password1234 password12345 password123456 password1234! passwordpassword p@ssw0rd1234
    passw0rd1234 password123! password2024 password2025 password2026 mypassword123
    qwertyuiop12 qwertyuiopas qwertyuiopasdf qwerty123456 123456qwerty qwerty1234567
    1q2w3e4r5t6y 1qaz2wsx3edc zaq12wsxcde3 1qazxsw23edc asdfghjklqwe qazwsxedcrfv
    abcdefghijkl abcd12345678 aaaaaaaaaaaa abc123abc123 iloveyou1234 welcome12345
    letmein12345 administrator administrator1 adminadmin123 admin1234567 changeme1234
    football1234 baseball1234 sunshine1234 trustno1trustno1 monkey123456 dragon123456
    superman1234 starwars1234 princess1234 whatever1234 iloveyou123! welcome123!
    vesseltracking vesseltracking1 trackingsystem
    """.split()  # noqa: SIM905  # a word block reads better than 60 quoted strings
)


def check_password(password: str, email: str) -> None:
    """Raise ValueError naming the first rule the password breaks."""
    if len(password) < MIN_LENGTH:
        raise ValueError(f"must be at least {MIN_LENGTH} characters")
    if len(password) > MAX_LENGTH:
        raise ValueError(f"must be at most {MAX_LENGTH} characters")
    if password.lower() in COMMON_PASSWORDS:
        raise ValueError("is too common")
    if password.strip().lower() == email.strip().lower():
        raise ValueError("must not equal the email address")
