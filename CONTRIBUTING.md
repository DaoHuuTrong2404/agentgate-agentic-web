# Contributing to AgentGate

Thank you for your interest in improving **AgentGate** (`agentgate-agentic-web`).

## Ways to Contribute

- Report bugs, bypass vectors, or spec conformance gaps via GitHub Issues.
- Add test vectors for RFC 8785 canonicalization, Ed25519 verification, or prompt-injection detection.
- Improve documentation (`README.md`, `PROTOCOL_SPEC.md`) and browser interoperability demos.

## Local Setup & Verification

Prerequisites: **Node.js 22+** and **Python 3.10+** with `cryptography`.

```bash
git clone https://github.com/DaoHuuTrong2404/agentgate-agentic-web.git
cd agentgate-agentic-web

# Node.js SDK & manifest signature tests (zero runtime dependencies)
node --test tests/test_sdk.mjs

# Cross-language Ed25519 & adversarial firewall suite
python -m pip install cryptography
python tests/verify_agent_gate.py
```

## Pull Request Guidelines

1. For larger protocol or security changes, open an issue first to align on design.
2. Keep each PR focused on one change and follow Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`).
3. Ensure both `node --test tests/test_sdk.mjs` and `python tests/verify_agent_gate.py` pass before opening a PR.
4. Do not commit generated caches (`__pycache__/`, `*.pyc`) or private signing keys.
5. By contributing, you agree that your contributions will be licensed under the repository's [MIT License](LICENSE).
