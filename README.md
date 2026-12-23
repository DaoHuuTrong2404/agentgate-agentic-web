# AgentGate — AgentManifest & Verified Action Gateway (`/.well-known/agent-actions.json`)

[![CI](https://github.com/DaoHuuTrong2404/agentgate-agentic-web/actions/workflows/ci.yml/badge.svg)](https://github.com/DaoHuuTrong2404/agentgate-agentic-web/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/DaoHuuTrong2404/agentgate-agentic-web)](https://github.com/DaoHuuTrong2404/agentgate-agentic-web/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0ea5e9)](https://daohuutrong2404.github.io/agentgate-agentic-web/)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20deps-0-10b981)](sdk/)

> **Open Agentic Web Challenge** (`cognizant-agenticweb.devpost.com`) — Open-Source Protocol Extension, Zero-Dependency SDK, & Live Agentic Website conforming to **Worldwide Agentic Web MVP Profile 0.3**.

**AgentGate** turns any static or dynamic website into a cryptographically verifiable, prompt-injection-resistant Open Agentic Website. It layers **RFC 8785 Canonical Ed25519 Manifest Signatures**, **Replay-Resistant Action Invocation Envelopes**, **Multi-Layer Prompt-Injection & `sly_data` DLP Firewalls**, and a **W3C WebMCP (`navigator.modelContext`) Bridge** directly atop Cognizant AI Lab's `agent-manifest.json` + Neuro SAN `.network.json` + Mozilla Otari BYOK standard.

## Quick Start

```bash
git clone https://github.com/DaoHuuTrong2404/agentgate-agentic-web.git
cd agentgate-agentic-web
node --test tests/test_sdk.mjs
```

Try the interactive studio directly in your browser: **[daohuutrong2404.github.io/agentgate-agentic-web](https://daohuutrong2404.github.io/agentgate-agentic-web/)**.

See [PROTOCOL_SPEC.md](PROTOCOL_SPEC.md) for the wire format, [CONTRIBUTING.md](CONTRIBUTING.md) to contribute, [SECURITY.md](SECURITY.md) for private vulnerability reporting, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## Why AgentGate? (Solving MVP Spec §5 & §7 Gaps)

The **Worldwide Agentic Web MVP Spec (v0.3)** identifies critical open challenges:
1. **Untrusted Instructions & Prompt Injection**: Peer definitions, DOM reviews, or external inputs can smuggle hidden directives trying to override agent behavior or silently trigger writes.
2. **Integrity & Versioning (§7)**: Without cryptographic signatures on action catalogs, a compromised CDN or MITM proxy can widen JSON schemas or inject malicious write actions.
3. **User-Owned Writes & TOCTOU**: An autonomous agent must never confirm its own `write`/`irreversible` mutations or race stale cart/account state.
4. **Private Context (`sly_data`) & BYOK Key Custody**: Visitor API keys (Mozilla Otari / OpenRouter) and private fields must never leak across peer-site boundaries.

## Protocol & Architecture

```
1. Discovery (MVP Profile 0.3 + AgentGate Extension)
   ├── /agent-manifest.json               # Network index, Otari BYOK router, peer allowlist
   ├── /agent_gate_commerce.network.json  # Neuro SAN declarative agent graph (JSON/HOCON)
   ├── /links.json & /agent-mcp.json      # Peer bindings & WebMCP/MCP capability metadata
   ├── /.well-known/agent-actions.json    # Ed25519-signed canonical action schemas + effects
   ├── /.well-known/jwks.json             # Publisher Ed25519 JWK verification public key
   └── /.well-known/agent-card.json       # A2A interoperability card

2. Fail-Closed Browser Verification (`sdk/`)
   ├── canonical-json.mjs       ▶ RFC 8785 deterministic JSON serialization
   ├── crypto-verifier.mjs      ▶ Ed25519 manifest & nonce-bound invocation verification
   ├── injection-firewall.mjs   ▶ Bidi/zero-width/CSS trap scanner + schema/proto guard + sly_data DLP
   └── agent-gate.mjs           ▶ WebMCP (`navigator.modelContext`) bridge + human confirmation gate
```

## Live Interactive Studio (`docs/index.html`)

- **Tab 1 — Agentified Storefront & WebMCP Console**: Interact with a live Nordic Gear store via Mozilla Otari / OpenRouter / Local Ollama BYOK or the zero-key deterministic planner, test human-approved `write`/`irreversible` checkouts, and test `sly_data` DLP filtering to a peer courier network.
- **Tab 2 — Adversarial Red-Team Firewall Arena**: Fire 5 live exploits (Hidden CSS prompt injection, Unicode Bidi Trojan `U+202E`, rogue peer `sly_data` exfiltration, Ed25519 replay nonce + TOCTOU conflict, JSON prototype pollution) and watch fail-closed defense in real time.
- **Tab 3 — Universal Website Agentifier & Ed25519 Signer**: Convert any static/dynamic site's actions into a signed `/.well-known/agent-actions.json` + JWK keypair directly in browser WebCrypto.

## Verification

1. **Node.js SDK & Manifest Cryptographic Suite**:
   ```bash
   node --test tests/test_sdk.mjs
   ```
2. **Cross-Language Python Ed25519 + Adversarial Firewall Suite**:
   ```bash
   python tests/verify_agent_gate.py
   ```
   (Verified with `lambai_overlord.py --exec-file` against `cryptography` Ed25519 cross-parity with Node WebCrypto).
