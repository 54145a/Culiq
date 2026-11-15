import type { MessageKey } from "@shared/i18n";

export type ThemePreference = "system" | "light" | "dark";

/** Every tool the agent can toggle. */
export type Capability =
	| "navigate"
	| "read_dom"
	| "screenshot"
	| "click"
	| "type"
	| "eval_js"
	| "list_tabs"
	| "switch_tab"
	| "reload_tab"
	| "fetch_url"
	| "read_console"
	| "use_skill"
	| "sandbox_exec"
	| "subtask"
	| "noop";

/**
 * Every capability the agent can toggle. Descriptions live on each tool in
 * `@shared/agent/tools` — this list only enumerates what can be enabled, so it
 * has no copy of the prose to fall out of date.
 */
export const CAPABILITIES: Capability[] = [
	"navigate",
	"read_dom",
	"screenshot",
	"click",
	"type",
	"eval_js",
	"list_tabs",
	"switch_tab",
	"reload_tab",
	"fetch_url",
	"read_console",
	"use_skill",
	"sandbox_exec",
	"subtask",
	"noop",
];

export interface ContextManagementConfig {
	enabled: boolean;
	/** Fraction of the context window that triggers compression (0-1). */
	thresholdRatio: number;
	/** Recent complete turns kept verbatim when compressing. */
	keepTurns: number;
	/** Optional manual context window size in tokens, overrides auto-detection. */
	windowOverride?: number;
}

export type ProviderType = "openai" | "anthropic";

export type ReasoningLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

/** Labels are message keys so the picker renders in the browser's language. */
export const REASONING_LEVELS: Array<{ value: ReasoningLevel | ""; label: MessageKey }> = [
	{ value: "", label: "reasoning_default" },
	{ value: "none", label: "reasoning_off" },
	{ value: "minimal", label: "reasoning_minimal" },
	{ value: "low", label: "reasoning_low" },
	{ value: "medium", label: "reasoning_medium" },
	{ value: "high", label: "reasoning_high" },
	{ value: "xhigh", label: "reasoning_maximum" },
];

/** Provider = API credentials group. Models are separate. */
export interface ProviderConfig {
	id: string;
	name: string;
	type: ProviderType;
	apiKey: string;
	baseUrl: string;
}

/** A model entry, linked to a provider. */
export interface ModelConfig {
	id: string;
	providerId: string;
	name: string;
	/** Disabled models are hidden from every picker and rejected at send. */
	enabled: boolean;
	/** Per-model context window override in tokens. If undefined, uses DEFAULT_CONTEXT_WINDOW. */
	contextWindow?: number;
	/** Per-model default reasoning level. If undefined, uses provider default. */
	reasoning?: ReasoningLevel;
}

const CULIQ_SETTINGS_VERSION = 7;

/** Per-model capability overrides. Keyed by model id (e.g. `"openai:gpt-4o"`). */
export interface ModelCapabilityConfig {
	/** Capabilities explicitly turned ON for this model. Only `screenshot` is
	 *  user-toggleable, and it is OFF unless listed here (vision models only). */
	enabledCapabilities: Capability[];
}

export interface CuliqSettings {
	version: typeof CULIQ_SETTINGS_VERSION;
	theme: ThemePreference;
	providers: ProviderConfig[];
	models: ModelConfig[];
	/** Capability overrides per model. The only user-toggleable capability is `screenshot`,
	 *  which is disabled by default and opted into per vision model; everything else
	 *  (including sandbox-exposed tools) is always enabled. */
	modelCapabilities: Record<string, ModelCapabilityConfig>;
	contextManagement: ContextManagementConfig;
	subAgentModel: string;
	/** Names of disabled custom tools (e.g. ["bing_search"]). */
	disabledTools: string[];
	/** Whether assistant thinking blocks start expanded in the transcript. */
	expandThinking: boolean;
	/** When true, Enter inserts a newline in the composer and Ctrl/Cmd+Enter sends. */
	enterNewline: boolean;
}

export const CONTEXT_MANAGEMENT_DEFAULTS: ContextManagementConfig = {
	enabled: true,
	thresholdRatio: 0.7,
	keepTurns: 4,
	windowOverride: undefined,
};

export const PROVIDER_DEFAULTS: Array<{
	id: string;
	name: string;
	type: ProviderType;
	baseUrl: string;
}> = [
	{
		id: "anthropic",
		name: "Anthropic",
		type: "anthropic",
		baseUrl: "https://api.anthropic.com",
	},
	{
		id: "openai",
		name: "OpenAI",
		type: "openai",
		baseUrl: "https://api.openai.com/v1",
	},
];

/** Default models shipped with the extension. */
const DEFAULT_MODELS: Array<{ providerId: string; name: string; contextWindow?: number }> = [
	{ providerId: "anthropic", name: "claude-sonnet-4-5-20250929" },
	{ providerId: "anthropic", name: "claude-haiku-3-5" },
	{ providerId: "anthropic", name: "claude-3-5-sonnet" },
	{ providerId: "openai", name: "gpt-4o" },
	{ providerId: "openai", name: "gpt-4o-mini" },
	{ providerId: "openai", name: "gpt-4-turbo" },
];

const STORAGE_KEY = `culiq.settings.v${CULIQ_SETTINGS_VERSION}`;
/** Storage key for the settings blob — exported so the panel can observe changes. */
export const SETTINGS_STORAGE_KEY = STORAGE_KEY;

export function defaultSettings(): CuliqSettings {
	const providers = PROVIDER_DEFAULTS.map((d) => ({
		id: d.id,
		name: d.name,
		type: d.type,
		apiKey: "",
		baseUrl: d.baseUrl,
	}));
	const models = DEFAULT_MODELS.map((m) => ({
		id: `${m.providerId}:${m.name}`,
		providerId: m.providerId,
		name: m.name,
		enabled: true,
		...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
	}));
	return {
		version: CULIQ_SETTINGS_VERSION,
		theme: "system",
		providers,
		models,
		modelCapabilities: {},
		contextManagement: { ...CONTEXT_MANAGEMENT_DEFAULTS },
		subAgentModel: "",
		disabledTools: [],
		expandThinking: false,
		enterNewline: false,
	};
}

interface StoredSettings {
	version?: number;
	theme?: unknown;
	providers?: ProviderConfig[];
	models?: ModelConfig[];
	defaultModelId?: string;
	modelCapabilities?: Record<string, ModelCapabilityConfig>;
	contextManagement?: Partial<ContextManagementConfig>;
	subAgentModel?: unknown;
	disabledTools?: unknown;
	expandThinking?: boolean;
	enterNewline?: boolean;
}

function normalizeSettings(stored: StoredSettings, base: CuliqSettings): CuliqSettings {
	return {
		version: CULIQ_SETTINGS_VERSION,
		theme: isThemePreference(stored.theme) ? stored.theme : base.theme,
		providers: Array.isArray(stored.providers) ? stored.providers : base.providers,
		models: Array.isArray(stored.models) ? stored.models : base.models,
		modelCapabilities: stored.modelCapabilities ?? {},
		contextManagement: { ...base.contextManagement, ...stored.contextManagement },
		subAgentModel: typeof stored.subAgentModel === "string" ? stored.subAgentModel : base.subAgentModel,
		disabledTools: Array.isArray(stored.disabledTools) ? stored.disabledTools : [],
		expandThinking: stored.expandThinking ?? base.expandThinking,
		enterNewline: stored.enterNewline ?? base.enterNewline,
	};
}

/** v6 had no enable/disable concept — every stored model was effectively enabled. */
function migrateV6(v6: StoredSettings): CuliqSettings {
	const models = (Array.isArray(v6.models) ? v6.models : []).map((m) => ({ ...m, enabled: true }));
	return normalizeSettings({ ...v6, models }, defaultSettings());
}

export async function loadSettings(): Promise<CuliqSettings> {
	const raw = await chrome.storage.local.get([STORAGE_KEY, "culiq.settings.v6"]);
	const stored = raw[STORAGE_KEY] as StoredSettings | undefined;
	if (stored && stored.version === CULIQ_SETTINGS_VERSION) {
		return normalizeSettings(stored, defaultSettings());
	}
	const v6 = raw["culiq.settings.v6"] as StoredSettings | undefined;
	if (v6 && v6.version === 6) {
		const migrated = migrateV6(v6);
		await saveSettings(migrated);
		return migrated;
	}
	return defaultSettings();
}

export async function saveSettings(settings: CuliqSettings): Promise<void> {
	await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function saveTheme(theme: Exclude<ThemePreference, "system">): Promise<void> {
	const settings = await loadSettings();
	await saveSettings({ ...settings, theme });
}

function isThemePreference(value: unknown): value is ThemePreference {
	return value === "system" || value === "light" || value === "dark";
}

/** The first enabled model in list order, if any. */
export function firstEnabledModel(settings: CuliqSettings): ModelConfig | undefined {
	return settings.models.find((m) => m.enabled);
}

/** Resolve a model id (`providerId:modelName`) to its provider and model. Disabled models never resolve. */
export function resolveModelId(modelId: string, settings: CuliqSettings): { provider: ProviderConfig; model: ModelConfig } | null {
	if (!modelId.includes(":")) return null;
	const model = settings.models.find((m) => m.id === modelId);
	if (!model || !model.enabled) return null;
	const provider = settings.providers.find((p) => p.id === model.providerId);
	return provider ? { provider, model } : null;
}
