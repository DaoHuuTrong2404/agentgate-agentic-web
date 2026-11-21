/**
 * Deterministic RFC 8785 (JCS-compatible) canonical JSON serializer.
 * Guarantees identical byte-for-byte UTF-8 representation across Browser, Node.js, and Python.
 */
export function canonicalizeValue(value) {
	if (
		value === null ||
		typeof value === "boolean" ||
		typeof value === "string"
	) {
		return JSON.stringify(value);
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new TypeError("Canonical JSON cannot serialize non-finite numbers");
		}
		return Object.is(value, -0) ? "0" : JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return (
			"[" +
			value
				.map((item) => canonicalizeValue(item === undefined ? null : item))
				.join(",") +
			"]"
		);
	}
	if (typeof value === "object") {
		const keys = Object.keys(value)
			.filter((k) => value[k] !== undefined && typeof value[k] !== "function")
			.sort();
		const parts = [];
		for (const k of keys) {
			parts.push(JSON.stringify(k) + ":" + canonicalizeValue(value[k]));
		}
		return "{" + parts.join(",") + "}";
	}
	throw new TypeError(`Unsupported type in canonical JSON: ${typeof value}`);
}

export function canonicalBytes(value) {
	return new TextEncoder().encode(canonicalizeValue(value));
}
