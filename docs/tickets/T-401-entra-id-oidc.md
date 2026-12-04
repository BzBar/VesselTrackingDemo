# T-401: Azure AD (Entra ID) OIDC provider

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E2 Enterprise integrations |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-103](T-103-local-auth.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Enterprise SSO as the primary login, keeping a local break-glass admin.

## Context
- `AuthProvider` protocol (T-103)
- SPEC §5.7, §9.3 Q5

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `OidcAuthProvider` with Authlib: Authorization Code + PKCE, state/nonce, token validation
- Map App Roles or Groups → internal roles; JIT provisioning
- Config to disable local login except break-glass

**Out**
- SCIM provisioning

## Acceptance criteria
- [ ] Login via an Entra test tenant works; role mapping applied
- [ ] A disabled Entra user cannot start a new session

## Tests
- Integration with a mock OIDC provider; manual test tenant
