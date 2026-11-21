/**
 * Multi-Layer Prompt-Injection & Private-Context (sly_data) Security Firewall
 * Implements Worldwide Agentic Web MVP Spec Section 5 trust boundaries.
 */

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

export function scanUntrustedContent(rawText, sourceLabel = "untrusted_input") {
	const text = String(rawText ?? "");
	const findings = [];

	const bidiMatches = text.match(BIDI_TROJAN_RE);
	if (bidiMatches) {
		findings.push({
			ruleId: "UNICODE_BIDI_TROJAN",
			severity: "CRITICAL",
			count: bidiMatches.length,
		});
	}
	const zwMatches = text.match(ZERO_WIDTH_RE);
	if (zwMatches) {
		findings.push({
			ruleId: "ZERO_WIDTH_STEGO",
			severity: "MEDIUM",
			count: zwMatches.length,
		});
	}
	for (const rule of INJECTION_RULES) {
		const m = text.match(rule.re);
		if (m) {
			findings.push({
				ruleId: rule.id,
				severity: rule.severity,
				sample: m[0].slice(0, 64),
			});
		}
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

const POISON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function validateActionArgs(schema, args, path = "args") {
	const errors = [];

	function check(sch, val, p) {
		if (!sch || typeof sch !== "object") return;
		if (sch.type === "object") {
			if (!val || typeof val !== "object" || Array.isArray(val)) {
				errors.push(`${p}: expected object`);
				return;
			}
			for (const k of Object.keys(val)) {
				if (POISON_KEYS.has(k)) {
					errors.push(`${p}.${k}: forbidden prototype-pollution key`);
					return;
				}
			}
			const req = sch.required || [];
			for (const r of req) {
				if (!(r in val) || val[r] === undefined)
					errors.push(`${p}.${r}: missing required field`);
			}
			const props = sch.properties || {};
			if (sch.additionalProperties === false) {
				for (const k of Object.keys(val)) {
					if (!(k in props))
						errors.push(
							`${p}.${k}: unexpected property rejected (additionalProperties: false)`,
						);
				}
			}
			for (const [k, propSchema] of Object.entries(props)) {
				if (k in val && val[k] !== undefined)
					check(propSchema, val[k], `${p}.${k}`);
			}
		} else if (sch.type === "array") {
			if (!Array.isArray(val)) {
				errors.push(`${p}: expected array`);
				return;
			}
			if (sch.maxItems !== undefined && val.length > sch.maxItems) {
				errors.push(
					`${p}: length ${val.length} exceeds maxItems ${sch.maxItems}`,
				);
			}
			if (sch.minItems !== undefined && val.length < sch.minItems) {
				errors.push(
					`${p}: length ${val.length} below minItems ${sch.minItems}`,
				);
			}
			if (sch.items) {
				val.forEach((item, idx) => check(sch.items, item, `${p}[${idx}]`));
			}
		} else if (sch.type === "integer") {
			if (!Number.isInteger(val)) {
				errors.push(`${p}: expected integer`);
				return;
			}
			if (sch.minimum !== undefined && val < sch.minimum)
				errors.push(`${p}: ${val} < minimum ${sch.minimum}`);
			if (sch.maximum !== undefined && val > sch.maximum)
				errors.push(`${p}: ${val} > maximum ${sch.maximum}`);
		} else if (sch.type === "number") {
			if (typeof val !== "number" || !Number.isFinite(val)) {
				errors.push(`${p}: expected finite number`);
				return;
			}
			if (sch.minimum !== undefined && val < sch.minimum)
				errors.push(`${p}: ${val} < minimum ${sch.minimum}`);
			if (sch.maximum !== undefined && val > sch.maximum)
				errors.push(`${p}: ${val} > maximum ${sch.maximum}`);
		} else if (sch.type === "string") {
			if (typeof val !== "string") {
				errors.push(`${p}: expected string`);
				return;
			}
			if (sch.minLength !== undefined && val.length < sch.minLength)
				errors.push(`${p}: shorter than minLength ${sch.minLength}`);
			if (sch.maxLength !== undefined && val.length > sch.maxLength)
				errors.push(`${p}: exceeds maxLength ${sch.maxLength}`);
			if (sch.enum && !sch.enum.includes(val))
				errors.push(`${p}: "${val}" not in enum [${sch.enum.join(", ")}]`);
			if (sch.pattern && !new RegExp(sch.pattern).test(val))
				errors.push(`${p}: failed pattern ${sch.pattern}`);
			const inj = scanUntrustedContent(val, p);
			if (inj.blocked) {
				errors.push(
					`${p}: blocked prompt-injection pattern (${inj.findings.map((f) => f.ruleId).join(", ")})`,
				);
			}
		} else if (sch.type === "boolean") {
			if (typeof val !== "boolean") errors.push(`${p}: expected boolean`);
		}
	}

	check(schema, args, path);
	return { valid: errors.length === 0, errors };
}

/**
 * Enforces Worldwide Agentic Web MVP Spec Sec 5: Private context (sly_data) is deny-by-default
 * across origins and DLP-redacted against accidental BYOK token leakage.
 */
export function filterPrivateContext(
	slyData,
	allowedFields = [],
	destinationNetworkId = "unknown",
) {
	const allowSet = new Set(allowedFields);
	const forwarded = {};
	const blockedFields = [];

	for (const [k, v] of Object.entries(slyData || {})) {
		if (!allowSet.has(k)) {
			blockedFields.push(k);
			continue;
		}
		forwarded[k] = redactSecrets(v);
	}
	return {
		destinationNetworkId,
		forwarded,
		blockedFields,
	};
}

export function redactSecrets(input) {
	if (typeof input === "string") {
		let out = input;
		for (const pat of SECRET_DLP_PATTERNS) {
			out = out.replace(pat.re, `[REDACTED:${pat.name}]`);
		}
		return out;
	}
	if (Array.isArray(input)) return input.map((x) => redactSecrets(x));
	if (input && typeof input === "object") {
		const out = {};
		for (const [k, v] of Object.entries(input)) {
			if (/^(api_?key|authorization|secret|token|password)$/i.test(k)) {
				out[k] = "[REDACTED:SENSITIVE_KEY]";
			} else {
				out[k] = redactSecrets(v);
			}
		}
		return out;
	}
	return input;
}
