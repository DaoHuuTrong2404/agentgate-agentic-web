import {
	verifyActionManifest,
	InvocationGuard,
	sha256Base64Url,
} from "./crypto-verifier.mjs";
import {
	scanUntrustedContent,
	validateActionArgs,
	filterPrivateContext,
	redactSecrets,
} from "./injection-firewall.mjs";

/**
 * AgentGate Runtime:
 * - Validates Worldwide Agentic Web MVP Profile 0.3 manifests & Neuro SAN network graphs
 * - Verifies Ed25519 signed `/.well-known/agent-actions.json`
 * - Bridges verified actions to W3C WebMCP (`navigator.modelContext`)
 * - Enforces human confirmation for write/irreversible actions and deny-by-default `sly_data`
 */
export class AgentGateRuntime {
	constructor({
		origin,
		agentManifest,
		networkDef,
		actionsManifest,
		publicJwk,
		getStateVersion = () => 0,
		onConfirmAction = null,
		onAuditEvent = null,
	}) {
		this.origin = origin;
		this.agentManifest = agentManifest;
		this.networkDef = networkDef;
		this.actionsManifest = actionsManifest;
		this.publicJwk = publicJwk;
		this.getStateVersion = getStateVersion;
		this.onConfirmAction = onConfirmAction;
		this.onAuditEvent = onAuditEvent || (() => {});
		this.handlers = new Map();
		this.guard = new InvocationGuard({ origin });
		this.verifiedManifestStatus = null;
		this.approvedPeerOrigins = new Set();
		this.callCounts = new Map();
	}

	log(kind, detail) {
		this.onAuditEvent({
			ts: new Date().toISOString(),
			kind,
			detail: redactSecrets(detail),
		});
	}

	validateNetworkSchema(net) {
		if (!net || !Array.isArray(net.tools) || !net.tools.length) {
			return { ok: false, reason: "NETWORK_MISSING_TOOLS_ARRAY" };
		}
		const names = new Set();
		for (const tool of net.tools) {
			if (!tool.name || !tool.function?.description) {
				return {
					ok: false,
					reason: `AGENT_MALFORMED_ENTRY: ${tool.name || "unnamed"}`,
				};
			}
			if (names.has(tool.name))
				return { ok: false, reason: `DUPLICATE_AGENT_NAME: ${tool.name}` };
			names.add(tool.name);
			if (tool.instructions) {
				const inj = scanUntrustedContent(
					tool.instructions,
					`agent:${tool.name}`,
				);
				if (inj.blocked) {
					return {
						ok: false,
						reason: `PROMPT_INJECTION_IN_AGENT_INSTRUCTIONS: ${tool.name}`,
					};
				}
			}
		}
		const front = this.agentManifest?.networks?.[0]?.front_man;
		if (front && !names.has(front)) {
			return { ok: false, reason: `MISSING_FRONT_MAN_AGENT: ${front}` };
		}
		return { ok: true, agentCount: names.size };
	}

	async verifySiteBundle() {
		const netCheck = this.validateNetworkSchema(this.networkDef);
		if (!netCheck.ok) {
			this.verifiedManifestStatus = { valid: false, reason: netCheck.reason };
			this.log("BUNDLE_REJECTED", this.verifiedManifestStatus);
			return this.verifiedManifestStatus;
		}
		const sigCheck = await verifyActionManifest(
			this.actionsManifest,
			this.publicJwk,
			this.origin,
		);
		this.verifiedManifestStatus = sigCheck;
		this.log(
			sigCheck.valid ? "MANIFEST_VERIFIED" : "MANIFEST_FAILED",
			sigCheck,
		);
		return sigCheck;
	}

	registerHandler(actionName, fn) {
		this.handlers.set(actionName, fn);
	}

	/**
	 * Registers verified actions with W3C WebMCP (`navigator.modelContext`) when available,
	 * or attaches a compliant polyfill cleanly.
	 */
	exposeWebMcpTools(nav = globalThis.navigator) {
		if (!this.verifiedManifestStatus?.valid) {
			throw new Error(
				"Refusing to expose WebMCP tools before cryptographic manifest verification passes",
			);
		}
		const target = nav || {};
		if (!target.modelContext) {
			const registry = new Map();
			target.modelContext = {
				__polyfill: "AgentGate-WebMCP-Polyfill/1.0",
				registerTool: (toolDef) => registry.set(toolDef.name, toolDef),
				listTools: () => [...registry.values()],
			};
		}
		const registered = [];
		for (const action of this.actionsManifest.actions || []) {
			const toolName = `agentgate_${action.name}`;
			target.modelContext.registerTool({
				name: toolName,
				description: `[effect:${action.effect}] ${action.description}`,
				inputSchema: action.inputSchema,
				execute: (args) => this.invokeAction(action.name, args),
			});
			registered.push(toolName);
		}
		this.log("WEBMCP_TOOLS_REGISTERED", {
			count: registered.length,
			tools: registered,
		});
		return registered;
	}

	async invokeAction(
		actionName,
		rawArgs = {},
		{ envelope = null, privateJwk = null } = {},
	) {
		if (!this.verifiedManifestStatus?.valid) {
			return { ok: false, error: "FAIL_CLOSED_UNVERIFIED_MANIFEST" };
		}
		const actionDef = (this.actionsManifest.actions || []).find(
			(a) => a.name === actionName,
		);
		if (!actionDef) {
			return { ok: false, error: `UNKNOWN_ACTION: ${actionName}` };
		}
		const handler = this.handlers.get(actionName);
		if (!handler) {
			return { ok: false, error: `MISSING_LOCAL_HANDLER: ${actionName}` };
		}

		// Strict schema & injection firewall
		const validation = validateActionArgs(
			actionDef.inputSchema,
			rawArgs,
			`action:${actionName}`,
		);
		if (!validation.valid) {
			this.log("ACTION_SCHEMA_REJECTED", {
				actionName,
				errors: validation.errors,
			});
			return {
				ok: false,
				error: "SCHEMA_OR_INJECTION_REJECTED",
				details: validation.errors,
			};
		}

		// Optional per-minute rate cap per action
		const calls = (this.callCounts.get(actionName) || 0) + 1;
		if (
			actionDef.rateLimitPerSession &&
			calls > actionDef.rateLimitPerSession
		) {
			return { ok: false, error: `RATE_LIMIT_EXCEEDED: ${actionName}` };
		}
		this.callCounts.set(actionName, calls);

		// Cryptographic invocation envelope check if supplied or privateJwk provided
		let verifiedEnvelope = envelope;
		if (!verifiedEnvelope && privateJwk) {
			verifiedEnvelope = await this.guard.createEnvelope({
				actionName,
				args: rawArgs,
				expectedStateVersion: this.getStateVersion(),
				privateJwk,
			});
		}
		if (verifiedEnvelope) {
			const envRes = await this.guard.verifyEnvelope(
				verifiedEnvelope,
				rawArgs,
				this.getStateVersion(),
				this.publicJwk,
			);
			if (!envRes.ok) {
				this.log("INVOCATION_CRYPTO_REJECTED", {
					actionName,
					reason: envRes.reason,
				});
				return { ok: false, error: envRes.reason };
			}
		}

		// Human-in-the-loop confirmation gate for write/irreversible effects
		if (
			actionDef.effect !== "read" &&
			actionDef.confirmationRequired !== false
		) {
			if (!this.onConfirmAction) {
				return { ok: false, error: "CONFIRMATION_REQUIRED_NO_UI_CALLBACK" };
			}
			const approved = await this.onConfirmAction({
				origin: this.origin,
				actionName,
				effect: actionDef.effect,
				args: rawArgs,
				argsSha256: await sha256Base64Url(rawArgs),
				stateVersion: this.getStateVersion(),
			});
			if (!approved) {
				this.log("USER_DECLINED_ACTION", { actionName });
				return { ok: false, error: "USER_CANCELLED_ACTION" };
			}
		}

		try {
			const result = await handler(rawArgs);
			const receipt = {
				receiptId: `rcpt_${Date.now().toString(36)}_${calls}`,
				origin: this.origin,
				actionName,
				effect: actionDef.effect,
				argsSha256: await sha256Base64Url(rawArgs),
				completedAt: new Date().toISOString(),
			};
			this.log("ACTION_EXECUTED", receipt);
			return { ok: true, result, receipt };
		} catch (err) {
			// MVP Spec 3.1: distinguish unknown outcome vs failure
			this.log("ACTION_EXECUTION_ERROR", { actionName, message: err.message });
			return { ok: false, outcome: "UNKNOWN_OR_FAILED", error: err.message };
		}
	}

	checkPeerOriginAccess(peerUrl, slyData = {}) {
		const urlObj = new URL(peerUrl);
		const peerOrigin = urlObj.origin;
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
