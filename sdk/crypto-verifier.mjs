import { canonicalizeValue, canonicalBytes } from "./canonical-json.mjs";

const subtle = globalThis.crypto?.subtle;

function getWebCrypto() {
	if (!subtle) {
		throw new Error(
			"WebCrypto SubtleCrypto is unavailable in this environment",
		);
	}
	return subtle;
}

export function bytesToBase64Url(bytes) {
	const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let bin = "";
	for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(b64u) {
	const pad = b64u.length % 4 === 0 ? "" : "=".repeat(4 - (b64u.length % 4));
	const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + pad;
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export async function sha256Base64Url(value) {
	const bytes =
		typeof value === "string"
			? new TextEncoder().encode(value)
			: canonicalBytes(value);
	const digest = await getWebCrypto().digest("SHA-256", bytes);
	return bytesToBase64Url(new Uint8Array(digest));
}

/**
 * Generates an Ed25519 JWK publisher keypair via native WebCrypto.
 */
export async function generatePublisherKeyPair(kid = "agentgate-ed25519-v1") {
	const kp = await getWebCrypto().generateKey({ name: "Ed25519" }, true, [
		"sign",
		"verify",
	]);
	const publicJwk = await getWebCrypto().exportKey("jwk", kp.publicKey);
	const privateJwk = await getWebCrypto().exportKey("jwk", kp.privateKey);
	publicJwk.kid = kid;
	publicJwk.alg = "EdDSA";
	publicJwk.use = "sig";
	privateJwk.kid = kid;
	return { kid, publicJwk, privateJwk };
}

/**
 * Computes canonical manifest body (stripping `signature` block) and signs it with Ed25519.
 */
export async function signActionManifest(
	manifestObj,
	privateJwk,
	kid = "agentgate-ed25519-v1",
) {
	const unsigned = structuredClone(manifestObj);
	delete unsigned.signature;
	const canonicalPayload = canonicalizeValue(unsigned);
	const sha256Digest = await sha256Base64Url(canonicalPayload);
	const privKey = await getWebCrypto().importKey(
		"jwk",
		privateJwk,
		{ name: "Ed25519" },
		false,
		["sign"],
	);
	const sigBuf = await getWebCrypto().sign(
		"Ed25519",
		privKey,
		new TextEncoder().encode(canonicalPayload),
	);

	return {
		...unsigned,
		signature: {
			alg: "EdDSA",
			crv: "Ed25519",
			kid,
			canonicalization: "RFC8785-JCS",
			payloadSha256: sha256Digest,
			signedAt: new Date().toISOString(),
			sig: bytesToBase64Url(new Uint8Array(sigBuf)),
		},
	};
}

/**
 * Fail-closed cryptographic verification of `/.well-known/agent-actions.json`.
 * Checks SHA-256 canonical payload digest AND Ed25519 publisher signature.
 */
export async function verifyActionManifest(
	signedManifest,
	publicJwk,
	expectedOrigin = null,
) {
	if (
		!signedManifest ||
		typeof signedManifest !== "object" ||
		!signedManifest.signature
	) {
		return { valid: false, reason: "MISSING_SIGNATURE_ENVELOPE" };
	}
	if (expectedOrigin && signedManifest.origin !== expectedOrigin) {
		return {
			valid: false,
			reason: `ORIGIN_MISMATCH: expected ${expectedOrigin}, got ${signedManifest.origin}`,
		};
	}
	const { signature } = signedManifest;
	if (signature.alg !== "EdDSA" || !signature.sig || !signature.payloadSha256) {
		return { valid: false, reason: "MALFORMED_SIGNATURE_FIELDS" };
	}

	const unsigned = structuredClone(signedManifest);
	delete unsigned.signature;
	const canonicalPayload = canonicalizeValue(unsigned);
	const actualDigest = await sha256Base64Url(canonicalPayload);
	if (actualDigest !== signature.payloadSha256) {
		return { valid: false, reason: "SHA256_DIGEST_MISMATCH_TAMPERED_MANIFEST" };
	}

	try {
		const pubKey = await getWebCrypto().importKey(
			"jwk",
			publicJwk,
			{ name: "Ed25519" },
			false,
			["verify"],
		);
		const ok = await getWebCrypto().verify(
			"Ed25519",
			pubKey,
			base64UrlToBytes(signature.sig),
			new TextEncoder().encode(canonicalPayload),
		);
		return ok
			? {
					valid: true,
					reason: "ED25519_VERIFIED",
					payloadSha256: actualDigest,
					kid: signature.kid,
				}
			: { valid: false, reason: "ED25519_INVALID_SIGNATURE" };
	} catch (err) {
		return { valid: false, reason: `CRYPTO_VERIFY_ERROR: ${err.message}` };
	}
}

/**
 * Replay-resistant Action Invocation Envelope signer & verifier.
 */
export class InvocationGuard {
	constructor({ origin, ttlMs = 120_000 } = {}) {
		this.origin = origin;
		this.ttlMs = ttlMs;
		this.seenNonces = new Map();
	}

	pruneNonces(nowMs) {
		for (const [nonce, exp] of this.seenNonces.entries()) {
			if (exp < nowMs) this.seenNonces.delete(nonce);
		}
	}

	async createEnvelope({
		actionName,
		args,
		expectedStateVersion,
		privateJwk,
		kid = "agentgate-ed25519-v1",
	}) {
		const now = Date.now();
		const rand = new Uint8Array(12);
		globalThis.crypto.getRandomValues(rand);
		const body = {
			origin: this.origin,
			actionName,
			argsHash: await sha256Base64Url(args),
			expectedStateVersion,
			nonce: bytesToBase64Url(rand),
			issuedAtMs: now,
			expiresAtMs: now + this.ttlMs,
		};
		const privKey = await getWebCrypto().importKey(
			"jwk",
			privateJwk,
			{ name: "Ed25519" },
			false,
			["sign"],
		);
		const sigBuf = await getWebCrypto().sign(
			"Ed25519",
			privKey,
			canonicalBytes(body),
		);
		return { ...body, kid, sig: bytesToBase64Url(new Uint8Array(sigBuf)) };
	}

	async verifyEnvelope(
		envelope,
		args,
		currentStateVersion,
		publicJwk,
		nowMs = Date.now(),
	) {
		this.pruneNonces(nowMs);
		if (!envelope || envelope.origin !== this.origin) {
			return { ok: false, reason: "INVOCATION_ORIGIN_MISMATCH" };
		}
		if (nowMs > envelope.expiresAtMs) {
			return { ok: false, reason: "INVOCATION_TOKEN_EXPIRED" };
		}
		if (this.seenNonces.has(envelope.nonce)) {
			return { ok: false, reason: "REPLAY_NONCE_DETECTED" };
		}
		if (
			envelope.expectedStateVersion !== undefined &&
			currentStateVersion !== undefined &&
			envelope.expectedStateVersion !== currentStateVersion
		) {
			return { ok: false, reason: "STALE_STATE_TOCTOU_REJECTED" };
		}
		const actualArgsHash = await sha256Base64Url(args);
		if (actualArgsHash !== envelope.argsHash) {
			return { ok: false, reason: "ARGUMENT_TAMPER_DETECTED" };
		}

		const body = {
			origin: envelope.origin,
			actionName: envelope.actionName,
			argsHash: envelope.argsHash,
			expectedStateVersion: envelope.expectedStateVersion,
			nonce: envelope.nonce,
			issuedAtMs: envelope.issuedAtMs,
			expiresAtMs: envelope.expiresAtMs,
		};
		const pubKey = await getWebCrypto().importKey(
			"jwk",
			publicJwk,
			{ name: "Ed25519" },
			false,
			["verify"],
		);
		const valid = await getWebCrypto().verify(
			"Ed25519",
			pubKey,
			base64UrlToBytes(envelope.sig),
			canonicalBytes(body),
		);
		if (!valid) {
			return { ok: false, reason: "INVALID_INVOCATION_SIGNATURE" };
		}
		this.seenNonces.set(envelope.nonce, envelope.expiresAtMs);
		return { ok: true, reason: "INVOCATION_VERIFIED" };
	}
}
