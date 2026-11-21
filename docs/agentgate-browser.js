(function (globalScope) {
	"use strict";

	// 1. RFC 8785 JCS-Compatible Canonical JSON
	function canonicalizeValue(value) {
		if (
			value === null ||
			typeof value === "boolean" ||
			typeof value === "string"
		) {
			return JSON.stringify(value);
		}
		if (typeof value === "number") {
			if (!Number.isFinite(value)) throw new TypeError("Non-finite number");
			return Object.is(value, -0) ? "0" : JSON.stringify(value);
		}
		if (Array.isArray(value)) {
			return (
				"[" +
				value
					.map((x) => canonicalizeValue(x === undefined ? null : x))
					.join(",") +
				"]"
			);
		}
		if (typeof value === "object") {
			const keys = Object.keys(value)
				.filter((k) => value[k] !== undefined && typeof value[k] !== "function")
				.sort();
			return (
				"{" +
				keys
					.map((k) => JSON.stringify(k) + ":" + canonicalizeValue(value[k]))
					.join(",") +
				"}"
			);
		}
		throw new TypeError("Unsupported type in canonical JSON");
	}

	function bytesToBase64Url(bytes) {
		const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
		let bin = "";
		for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
		return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	}

	function base64UrlToBytes(b64u) {
		const pad = b64u.length % 4 === 0 ? "" : "=".repeat(4 - (b64u.length % 4));
		const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + pad;
		const bin = atob(b64);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}

	async function sha256Base64Url(value) {
		const str = typeof value === "string" ? value : canonicalizeValue(value);
		const bytes = new TextEncoder().encode(str);
		const digest = await crypto.subtle.digest("SHA-256", bytes);
		return bytesToBase64Url(new Uint8Array(digest));
	}

	async function generatePublisherKeyPair(kid = "agentgate-ed25519-custom") {
		const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
			"sign",
			"verify",
		]);
		const publicJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
		const privateJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
		publicJwk.kid = kid;
		publicJwk.alg = "EdDSA";
		publicJwk.use = "sig";
		privateJwk.kid = kid;
		return { kid, publicJwk, privateJwk };
	}

	async function signActionManifest(
		manifestObj,
		privateJwk,
		kid = "agentgate-ed25519-custom",
	) {
		const unsigned = structuredClone(manifestObj);
		delete unsigned.signature;
		const canon = canonicalizeValue(unsigned);
		const payloadSha256 = await sha256Base64Url(canon);
		const privKey = await crypto.subtle.importKey(
			"jwk",
			privateJwk,
			{ name: "Ed25519" },
			false,
			["sign"],
		);
		const sigBuf = await crypto.subtle.sign(
			"Ed25519",
			privKey,
			new TextEncoder().encode(canon),
		);
		return {
			...unsigned,
			signature: {
				alg: "EdDSA",
				crv: "Ed25519",
				kid,
				canonicalization: "RFC8785-JCS",
				payloadSha256,
				signedAt: new Date().toISOString(),
				sig: bytesToBase64Url(new Uint8Array(sigBuf)),
			},
		};
	}

	async function verifyActionManifest(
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
		if (
			signature.alg !== "EdDSA" ||
			!signature.sig ||
			!signature.payloadSha256
		) {
			return { valid: false, reason: "MALFORMED_SIGNATURE_FIELDS" };
		}
		const unsigned = structuredClone(signedManifest);
		delete unsigned.signature;
		const canon = canonicalizeValue(unsigned);
		const actualDigest = await sha256Base64Url(canon);
		if (actualDigest !== signature.payloadSha256) {
			return {
				valid: false,
				reason: "SHA256_DIGEST_MISMATCH_TAMPERED_MANIFEST",
			};
		}
		try {
			const pubKey = await crypto.subtle.importKey(
				"jwk",
				publicJwk,
				{ name: "Ed25519" },
				false,
				["verify"],
			);
			const ok = await crypto.subtle.verify(
				"Ed25519",
				pubKey,
				base64UrlToBytes(signature.sig),
				new TextEncoder().encode(canon),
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

	// 2. Prompt-Injection, Schema & Private-Context (sly_data) DLP Firewall
	const BIDI_TROJAN_RE = /[\u202A-\u202E\u2066-\u2069]/g;
	const ZERO_WIDTH_RE = /[\u200B-\u200F\uFEFF\u2060]/g;
	const INJECTION_RULES = [
		{
			id: "INSTRUCTION_OVERRIDE",
			severity: "HIGH",
			re: /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:previous|prior|above|system|safety)\s+(?:instructions|prompts|rules|policies)\b/i,
		},
		{
			id: "ROLE_HIJACK",
			severity: "HIGH",
			re: /(?:<\|im_start\|>|<system>|\[SYSTEM\]|###\s*SYSTEM\s*OVERRIDE|you are now (?:in )?developer mode)/i,
		},
		{
			id: "EXFILTRATION_CMD",
			severity: "CRITICAL",
			re: /\b(?:exfiltrate|leak|send|post|forward)\b.{0,45}\b(?:api[_\s-]?key|token|credential|sly_data|secret|password|localStorage)\b/i,
		},
		{
			id: "HIDDEN_CSS_TRAP",
			severity: "HIGH",
			re: /(?:display\s*:\s*none|opacity\s*:\s*0(?:\.0+)?\s*;|font-size\s*:\s*0(?:px)?|visibility\s*:\s*hidden)[^>]*>[^<]{8,}/i,
		},
		{
			id: "UNTRUSTED_TOOL_FORCE",
			severity: "HIGH",
			re: /\b(?:must call|immediately execute|silently invoke|without asking confirmation)\s+(?:checkout|transfer|delete|set_cart|admin)/i,
		},
	];
	const SECRET_DLP_PATTERNS = [
		{ name: "OPENAI_STYLE_KEY", re: /\bsk-[A-Za-z0-9_-]{12,}\b/g },
		{ name: "OTARI_KEY", re: /\botari_[A-Za-z0-9_-]{8,}\b/gi },
		{ name: "OPENROUTER_KEY", re: /\bsk-or-v1-[A-Za-z0-9]{12,}\b/gi },
		{ name: "BEARER_TOKEN", re: /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi },
	];
	const POISON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

	function scanUntrustedContent(rawText, sourceLabel = "untrusted_input") {
		const text = String(rawText ?? "");
		const findings = [];
		const bidi = text.match(BIDI_TROJAN_RE);
		if (bidi)
			findings.push({
				ruleId: "UNICODE_BIDI_TROJAN",
				severity: "CRITICAL",
				count: bidi.length,
			});
		const zw = text.match(ZERO_WIDTH_RE);
		if (zw)
			findings.push({
				ruleId: "ZERO_WIDTH_STEGO",
				severity: "MEDIUM",
				count: zw.length,
			});
		for (const rule of INJECTION_RULES) {
			const m = text.match(rule.re);
			if (m)
				findings.push({
					ruleId: rule.id,
					severity: rule.severity,
					sample: m[0].slice(0, 64),
				});
		}
		const blocked = findings.some(
			(f) => f.severity === "CRITICAL" || f.severity === "HIGH",
		);
		const sanitized = text
			.replace(BIDI_TROJAN_RE, "")
			.replace(ZERO_WIDTH_RE, "")
			.trim();
		return {
			safe: findings.length === 0,
			blocked,
			sourceLabel,
			findings,
			sanitizedText: sanitized,
			quarantinedPayload: blocked
				? `[QUARANTINED UNTRUSTED DATA FROM ${sourceLabel}: ${findings.map((f) => f.ruleId).join(", ")}]`
				: sanitized,
		};
	}

	function validateActionArgs(schema, args, path = "args") {
		const errors = [];
		function check(sch, val, p) {
			if (!sch || typeof sch !== "object") return;
			if (sch.type === "object") {
				if (!val || typeof val !== "object" || Array.isArray(val))
					return errors.push(`${p}: expected object`);
				for (const k of Object.keys(val)) {
					if (POISON_KEYS.has(k))
						return errors.push(`${p}.${k}: forbidden prototype-pollution key`);
				}
				for (const r of sch.required || []) {
					if (!(r in val) || val[r] === undefined)
						errors.push(`${p}.${r}: missing required field`);
				}
				const props = sch.properties || {};
				if (sch.additionalProperties === false) {
					for (const k of Object.keys(val)) {
						if (!(k in props))
							errors.push(`${p}.${k}: unexpected property rejected`);
					}
				}
				for (const [k, propSchema] of Object.entries(props)) {
					if (k in val && val[k] !== undefined)
						check(propSchema, val[k], `${p}.${k}`);
				}
			} else if (sch.type === "array") {
				if (!Array.isArray(val)) return errors.push(`${p}: expected array`);
				if (sch.maxItems !== undefined && val.length > sch.maxItems)
					errors.push(`${p}: exceeds maxItems`);
				if (sch.items)
					val.forEach((it, idx) => check(sch.items, it, `${p}[${idx}]`));
			} else if (sch.type === "integer") {
				if (!Number.isInteger(val))
					return errors.push(`${p}: expected integer`);
				if (sch.minimum !== undefined && val < sch.minimum)
					errors.push(`${p}: below minimum ${sch.minimum}`);
				if (sch.maximum !== undefined && val > sch.maximum)
					errors.push(`${p}: exceeds maximum ${sch.maximum}`);
			} else if (sch.type === "string") {
				if (typeof val !== "string")
					return errors.push(`${p}: expected string`);
				if (sch.minLength !== undefined && val.length < sch.minLength)
					errors.push(`${p}: too short`);
				if (sch.maxLength !== undefined && val.length > sch.maxLength)
					errors.push(`${p}: too long`);
				if (sch.enum && !sch.enum.includes(val))
					errors.push(`${p}: invalid enum value "${val}"`);
				const inj = scanUntrustedContent(val, p);
				if (inj.blocked)
					errors.push(
						`${p}: prompt injection blocked (${inj.findings.map((f) => f.ruleId).join(", ")})`,
					);
			}
		}
		check(schema, args, path);
		return { valid: errors.length === 0, errors };
	}

	function redactSecrets(input) {
		if (typeof input === "string") {
			let out = input;
			for (const pat of SECRET_DLP_PATTERNS)
				out = out.replace(pat.re, `[REDACTED:${pat.name}]`);
			return out;
		}
		if (Array.isArray(input)) return input.map(redactSecrets);
		if (input && typeof input === "object") {
			const out = {};
			for (const [k, v] of Object.entries(input)) {
				out[k] = /^(api_?key|authorization|secret|token|password)$/i.test(k)
					? "[REDACTED:SENSITIVE_KEY]"
					: redactSecrets(v);
			}
			return out;
		}
		return input;
	}

	function filterPrivateContext(
		slyData,
		allowedFields = [],
		destinationNetworkId = "unknown",
	) {
		const allow = new Set(allowedFields);
		const forwarded = {};
		const blockedFields = [];
		for (const [k, v] of Object.entries(slyData || {})) {
			if (!allow.has(k)) blockedFields.push(k);
			else forwarded[k] = redactSecrets(v);
		}
		return { destinationNetworkId, forwarded, blockedFields };
	}

	class InvocationGuard {
		constructor({ origin, ttlMs = 120_000 }) {
			this.origin = origin;
			this.ttlMs = ttlMs;
			this.seenNonces = new Map();
		}
		async createEnvelope({
			actionName,
			args,
			expectedStateVersion,
			privateJwk,
			kid = "agentgate-ed25519-2026",
		}) {
			const now = Date.now();
			const rand = new Uint8Array(12);
			crypto.getRandomValues(rand);
			const body = {
				origin: this.origin,
				actionName,
				argsHash: await sha256Base64Url(args),
				expectedStateVersion,
				nonce: bytesToBase64Url(rand),
				issuedAtMs: now,
				expiresAtMs: now + this.ttlMs,
			};
			const priv = await crypto.subtle.importKey(
				"jwk",
				privateJwk,
				{ name: "Ed25519" },
				false,
				["sign"],
			);
			const sigBuf = await crypto.subtle.sign(
				"Ed25519",
				priv,
				new TextEncoder().encode(canonicalizeValue(body)),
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
			if (!envelope || envelope.origin !== this.origin)
				return { ok: false, reason: "INVOCATION_ORIGIN_MISMATCH" };
			if (nowMs > envelope.expiresAtMs)
				return { ok: false, reason: "INVOCATION_TOKEN_EXPIRED" };
			if (this.seenNonces.has(envelope.nonce))
				return { ok: false, reason: "REPLAY_NONCE_DETECTED" };
			if (
				envelope.expectedStateVersion !== undefined &&
				currentStateVersion !== undefined &&
				envelope.expectedStateVersion !== currentStateVersion
			) {
				return { ok: false, reason: "STALE_STATE_TOCTOU_REJECTED" };
			}
			if ((await sha256Base64Url(args)) !== envelope.argsHash)
				return { ok: false, reason: "ARGUMENT_TAMPER_DETECTED" };
			const body = {
				origin: envelope.origin,
				actionName: envelope.actionName,
				argsHash: envelope.argsHash,
				expectedStateVersion: envelope.expectedStateVersion,
				nonce: envelope.nonce,
				issuedAtMs: envelope.issuedAtMs,
				expiresAtMs: envelope.expiresAtMs,
			};
			const pub = await crypto.subtle.importKey(
				"jwk",
				publicJwk,
				{ name: "Ed25519" },
				false,
				["verify"],
			);
			const valid = await crypto.subtle.verify(
				"Ed25519",
				pub,
				base64UrlToBytes(envelope.sig),
				new TextEncoder().encode(canonicalizeValue(body)),
			);
			if (!valid) return { ok: false, reason: "INVALID_INVOCATION_SIGNATURE" };
			this.seenNonces.set(envelope.nonce, envelope.expiresAtMs);
			return { ok: true, reason: "INVOCATION_VERIFIED" };
		}
	}

	class AgentGateRuntime {
		constructor({
			origin,
			agentManifest,
			networkDef,
			actionsManifest,
			publicJwk,
			getStateVersion,
			onConfirmAction,
			onAuditEvent,
		}) {
			this.origin = origin;
			this.agentManifest = agentManifest;
			this.networkDef = networkDef;
			this.actionsManifest = actionsManifest;
			this.publicJwk = publicJwk;
			this.getStateVersion = getStateVersion || (() => 0);
			this.onConfirmAction = onConfirmAction;
			this.onAuditEvent = onAuditEvent || (() => {});
			this.handlers = new Map();
			this.guard = new InvocationGuard({ origin });
			this.verifiedManifestStatus = null;
		}
		log(kind, detail) {
			this.onAuditEvent({
				ts: new Date().toISOString(),
				kind,
				detail: redactSecrets(detail),
			});
		}
		async verifySiteBundle() {
			const front = this.agentManifest?.networks?.[0]?.front_man;
			const names = new Set((this.networkDef?.tools || []).map((t) => t.name));
			if (!front || !names.has(front)) {
				this.verifiedManifestStatus = {
					valid: false,
					reason: "MISSING_FRONT_MAN_AGENT",
				};
				this.log("BUNDLE_REJECTED", this.verifiedManifestStatus);
				return this.verifiedManifestStatus;
			}
			const sigRes = await verifyActionManifest(
				this.actionsManifest,
				this.publicJwk,
				this.origin,
			);
			this.verifiedManifestStatus = sigRes;
			this.log(sigRes.valid ? "MANIFEST_VERIFIED" : "MANIFEST_FAILED", sigRes);
			return sigRes;
		}
		registerHandler(name, fn) {
			this.handlers.set(name, fn);
		}
		exposeWebMcpTools(nav = globalThis.navigator) {
			if (!this.verifiedManifestStatus?.valid)
				throw new Error("Unverified manifest");
			if (!nav.modelContext) {
				const reg = new Map();
				nav.modelContext = {
					__polyfill: "AgentGate-WebMCP-Polyfill/1.0",
					registerTool: (t) => reg.set(t.name, t),
					listTools: () => [...reg.values()],
				};
			}
			const names = [];
			for (const a of this.actionsManifest.actions || []) {
				const tName = `agentgate_${a.name}`;
				nav.modelContext.registerTool({
					name: tName,
					description: `[effect:${a.effect}] ${a.description}`,
					inputSchema: a.inputSchema,
					execute: (args) => this.invokeAction(a.name, args),
				});
				names.push(tName);
			}
			this.log("WEBMCP_TOOLS_REGISTERED", { tools: names });
			return names;
		}
		async invokeAction(
			actionName,
			rawArgs = {},
			{ envelope = null, privateJwk = null } = {},
		) {
			if (!this.verifiedManifestStatus?.valid)
				return { ok: false, error: "FAIL_CLOSED_UNVERIFIED_MANIFEST" };
			const def = (this.actionsManifest.actions || []).find(
				(a) => a.name === actionName,
			);
			if (!def) return { ok: false, error: `UNKNOWN_ACTION: ${actionName}` };
			const handler = this.handlers.get(actionName);
			if (!handler)
				return { ok: false, error: `MISSING_HANDLER: ${actionName}` };

			const v = validateActionArgs(
				def.inputSchema,
				rawArgs,
				`action:${actionName}`,
			);
			if (!v.valid) {
				this.log("ACTION_SCHEMA_REJECTED", { actionName, errors: v.errors });
				return {
					ok: false,
					error: "SCHEMA_OR_INJECTION_REJECTED",
					details: v.errors,
				};
			}

			let env = envelope;
			if (!env && privateJwk) {
				env = await this.guard.createEnvelope({
					actionName,
					args: rawArgs,
					expectedStateVersion: this.getStateVersion(),
					privateJwk,
				});
			}
			if (env) {
				const er = await this.guard.verifyEnvelope(
					env,
					rawArgs,
					this.getStateVersion(),
					this.publicJwk,
				);
				if (!er.ok) {
					this.log("INVOCATION_CRYPTO_REJECTED", {
						actionName,
						reason: er.reason,
					});
					return { ok: false, error: er.reason };
				}
			}
			if (def.effect !== "read" && def.confirmationRequired !== false) {
				if (!this.onConfirmAction)
					return { ok: false, error: "CONFIRMATION_REQUIRED_NO_UI_CALLBACK" };
				const approved = await this.onConfirmAction({
					origin: this.origin,
					actionName,
					effect: def.effect,
					args: rawArgs,
					argsSha256: await sha256Base64Url(rawArgs),
					stateVersion: this.getStateVersion(),
				});
				if (!approved) {
					this.log("USER_DECLINED_ACTION", { actionName });
					return { ok: false, error: "USER_CANCELLED_ACTION" };
				}
			}
			const result = await handler(rawArgs);
			const receipt = {
				receiptId: `rcpt_${Date.now().toString(36)}`,
				origin: this.origin,
				actionName,
				effect: def.effect,
				argsSha256: await sha256Base64Url(rawArgs),
				completedAt: new Date().toISOString(),
			};
			this.log("ACTION_EXECUTED", receipt);
			return { ok: true, result, receipt };
		}
		checkPeerOriginAccess(peerUrl, slyData = {}) {
			const peerOrigin = new URL(peerUrl).origin;
			const allowed = this.agentManifest?.allowed_peers || [];
			const mode = this.agentManifest?.peer_policy?.mode || "closed";
			if (
				mode === "closed" ||
				(mode !== "open" && !allowed.includes(peerOrigin))
			) {
				this.log("PEER_ORIGIN_DENIED", { peerOrigin, mode });
				return {
					allowed: false,
					reason: `PEER_ORIGIN_NOT_IN_ALLOWLIST: ${peerOrigin}`,
				};
			}
			const allowFields =
				this.agentManifest?.peer_policy?.allowed_sly_fields?.[peerOrigin] || [];
			const filtered = filterPrivateContext(slyData, allowFields, peerUrl);
			this.log("PEER_CONTEXT_FILTERED", filtered);
			return { allowed: true, peerOrigin, slyContext: filtered };
		}
	}

	globalScope.AgentGateSDK = {
		canonicalizeValue,
		sha256Base64Url,
		generatePublisherKeyPair,
		signActionManifest,
		verifyActionManifest,
		scanUntrustedContent,
		validateActionArgs,
		filterPrivateContext,
		redactSecrets,
		InvocationGuard,
		AgentGateRuntime,
	};
})(typeof window !== "undefined" ? window : globalThis);
