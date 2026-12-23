# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `main` / `v1.0.x` | Yes |

## Reporting a Vulnerability

If you discover a cryptographic flaw, signature bypass, prompt-injection firewall bypass, replay/TOCTOU vulnerability, or `sly_data` leak in **AgentGate**, **please do not open a public issue**.

Instead, report it privately through one of these channels:

1. **GitHub Private Vulnerability Reporting** (preferred): open the repository **Security** tab and click **Report a vulnerability**.
2. **Email:** `contact@dtronglab.me` with `[SECURITY] agentgate-agentic-web` in the subject line.

Please include:
- A minimal proof-of-concept payload or failing test case,
- The affected module (`sdk/canonical-json.mjs`, `sdk/crypto-verifier.mjs`, `sdk/injection-firewall.mjs`, or `sdk/agent-gate.mjs`),
- Expected fail-closed behavior vs. observed behavior.

## Response Timeline

- Initial acknowledgment target: within **72 hours**.
- Verified security fixes are shipped as a patch release with regression tests added to `tests/test_sdk.mjs` and `tests/verify_agent_gate.py`.
