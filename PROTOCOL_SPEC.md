# `/.well-known/agent-actions.json` Protocol Specification (v1.0)

*An Integrity, Authorization & Anti-Injection Extension for Worldwide Agentic Web MVP Profile 0.3*

## 1. Discovery Linkage

An Open Agentic Website publishing `/agent-manifest.json` advertises verified site actions via:
```json
"verified_actions": {
  "manifest_url": "./.well-known/agent-actions.json",
  "jwks_url": "./.well-known/jwks.json",
  "algorithm": "EdDSA",
  "canonicalization": "RFC8785-JCS"
}
```

## 2. Canonical Signing & Fail-Closed Verification

1. Remove the `signature` object from the manifest JSON.
2. Serialize the remaining object using **RFC 8785 JSON Canonicalization Scheme** (lexicographically sorted object keys, no insignificant whitespace, strict finite numbers).
3. Compute `payloadSha256 = base64url(SHA256(utf8(canonical)))`.
4. Sign `utf8(canonical)` with the publisher's **Ed25519** private key and publish the public JWK at `/.well-known/jwks.json`.
5. **Fail-Closed Rule**: Caller runtimes MUST check `manifest.origin === windowOrExpectedOrigin`, `actualSha256 === signature.payloadSha256`, and Ed25519 signature validity BEFORE registering any tool into `navigator.modelContext` (WebMCP) or executing handlers.

## 3. Effect Tiers & User-Owned Writes

| Effect | Confirmation Policy | TOCTOU Lock | Replay Guard |
|---|---|---|---|
| `read` | No prompt required | Optional | Rate limit |
| `write` | Mandatory UI review modal | Optional | Nonce + TTL |
| `irreversible` | Mandatory UI review modal + origin & SHA-256 args digest | Mandatory `expectedStateVersion` | Mandatory single-use nonce |

## 4. Private Context (`sly_data`) & Prompt-Injection Firewall

- Cross-origin `sly_data` forwarding is **deny-by-default**; only keys explicitly listed in `agent-manifest.json -> peer_policy.allowed_sly_fields[peerOrigin]` may be forwarded, after DLP regex scrubbing removes BYOK secrets (`sk-*`, `otari_*`, `Bearer *`).
- Untrusted DOM text, peer instructions, and tool string arguments are scanned for Unicode Bidi Trojan controls (`U+202A..U+202E`), zero-width steganography, CSS-hidden prompt traps, and instruction overrides prior to model or handler dispatch.
