import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import {
	loadSettings,
	PROVIDER_DEFAULTS,
	REASONING_LEVELS,
	type CuliqSettings,
	type ProviderConfig,
	saveSettings,
} from "@shared/config";
import { listModels } from "@shared/ai/list-models";
import { toolLabel } from "@shared/agent/tools/catalog";
import { buildUserSkill, deleteUserSkill, listSkills, saveUserSkill, setSkillEnabled, type Skill } from "@shared/skills";
import {
	loadMcpServers,
	saveMcpServers,
	testMcpConnection,
	type McpServerConfig,
	type McpTransport,
} from "@shared/mcp";
import { listUserCustomTools, saveCustomToolPackage, deleteUserCustomTool, extractMetaFromArtifact } from "@shared/custom-tools/storage";
import { syncBuiltinTools } from "@shared/custom-tools";
import type { CustomToolMeta } from "@shared/custom-tools";
import { t } from "@shared/i18n";

// Shared settings-form utilities (px arbitrary values: the panel root is
// 15px, rem utilities would shift metrics). Keep visual parity with the
// style.css rules they replaced.
const LABEL = "flex flex-col gap-[4px] text-[0.78rem] text-current/60";
const CONTROL = "text-[0.92rem] text-inherit";
const GROUP = "flex flex-col gap-[10px]";
// Sticky group header: layout + header typography + the panel-background
// veil that hides rows scrolling underneath.
const SUMMARY =
	"sticky top-0 z-[1] m-0 flex cursor-pointer items-center justify-between gap-[8px] bg-background py-[6px] text-[0.78rem] font-semibold tracking-[0.06em] uppercase text-current/60 select-none list-none [&::-webkit-details-marker]:hidden";
const HINT = "-mt-[8px] mb-0 text-[0.85rem] text-current/55 [overflow-wrap:anywhere]";
const ACTIONS = "flex items-center justify-end gap-[10px] pt-[4px]";
// Sticky save bar: same veil trick as the sticky group headers — the panel
// background hides rows scrolling underneath while Save stays reachable at
// the scrollport's bottom edge instead of the end of the form.
const SAVE_BAR = "sticky bottom-0 z-[1] flex items-center justify-end gap-[10px] bg-background py-[6px]";
const LIST = "grid gap-[6px]";
const DESC = "min-w-0 flex-1 flex-auto [overflow-wrap:break-word]";
const CHECK = "flex items-start gap-[8px] min-w-0 text-[0.85rem]";
const CHECKBOX = "mt-[2px] h-[16px] w-[16px] flex-none p-0 accent-primary";
const STATUS = "min-w-0 flex-1 text-[0.82rem] text-current/60 [overflow-wrap:anywhere]";
const DELETE_BTN =
	"ml-auto rounded-[6px] border border-danger/40 bg-none px-[8px] py-[1px] text-[0.72rem] text-danger cursor-pointer";
const PROVIDER_CARD = "flex flex-col gap-[10px] rounded-[8px] border border-current/[18%] px-[14px] py-[12px]";
const MODEL_ROW = "flex flex-col gap-[6px] rounded-[6px] border border-current/[15%] px-[10px] py-[8px]";
const MODEL_HEADER = "flex items-center gap-[8px] text-[0.85rem]";
const MODEL_CONTROLS = "flex flex-col gap-[4px] pl-[4px]";
const CONTROL_LABEL = "flex flex-col gap-[3px] text-[0.78rem] text-current/60";

function Field({
	label,
	type,
	value,
	placeholder,
	onInput,
}: {
	label: string;
	type: "text" | "password" | "number";
	value: string;
	placeholder?: string;
	onInput: (value: string) => void;
}) {
	return (
		<label className={LABEL}>
			<span>{label}</span>
			{type === "password" ? (
				<input className={CONTROL} type="password" value={value} placeholder={placeholder} onInput={(e) => onInput((e.target as HTMLInputElement).value)} onClick={(e) => e.stopPropagation()} />
			) : type === "number" ? (
				<input className={`${CONTROL} w-full`} type="number" value={value} placeholder={placeholder} onInput={(e) => onInput((e.target as HTMLInputElement).value)} onClick={(e) => e.stopPropagation()} />
			) : (
				<input className={CONTROL} type="text" value={value} placeholder={placeholder} onInput={(e) => onInput((e.target as HTMLInputElement).value)} onClick={(e) => e.stopPropagation()} />
			)}
		</label>
	);
}

// A checkbox row with a <code> name and an optional ": " description. Used for
// every capability / skill / MCP-server list so the code + text spacing and the
// markup stay consistent (DRY). Extra controls (buttons) go in `children`.
interface OpStatus {
	state: "ok" | "err";
	text: string;
}

/** Shared ok/err status plumbing for settings groups — Skills, MCP servers
 *  and Custom tools all reported async op results the same way, triply
 *  duplicated before this hook existed. */
function useOpStatus() {
	const [status, setStatus] = useState<OpStatus | null>(null);
	return {
		status,
		ok: (text: string) => setStatus({ state: "ok", text }),
		fail: (text: string) => setStatus({ state: "err", text }),
		failErr: (err: unknown) => setStatus({ state: "err", text: err instanceof Error ? err.message : String(err) }),
	};
}

function StatusLine({ status }: { status: OpStatus | null }) {
	return (
		<span className={`${STATUS} ${status?.state === "err" ? "text-danger" : status?.state === "ok" ? "text-success" : ""}`}>
			{status?.text ?? ""}
		</span>
	);
}

function CheckRow({
	code,
	checked,
	onToggle,
	disabled,
	desc,
	children,
}: {
	code: string;
	checked: boolean;
	onToggle?: (v: boolean) => void;
	disabled?: boolean;
	desc?: string;
	children?: ComponentChildren;
}) {
	return (
		<label className={CHECK}>
			<input
				className={CHECKBOX}
				type="checkbox"
				checked={checked}
				disabled={disabled}
				onChange={(e) => onToggle?.((e.target as HTMLInputElement).checked)}
			/>
			<code>{code}</code>
			{desc && <span className={DESC}>: {desc}</span>}
			{children}
		</label>
	);
}

function ProviderCard({
	provider,
	settings,
	remove,
	dirty,
}: {
	provider: ProviderConfig;
	settings: CuliqSettings;
	remove: () => void;
	dirty: () => void;
}) {
	const def = PROVIDER_DEFAULTS.find((d) => d.id === provider.id);
	const [fetching, setFetching] = useState(false);
	const [fetchError, setFetchError] = useState("");

	const fetchModels = async () => {
		setFetching(true);
		setFetchError("");
		try {
			const remote = await listModels(provider);
			for (const info of remote) {
				const id = `${provider.id}:${info.id}`;
				if (settings.models.some((m) => m.id === id)) continue;
				settings.models.push({
					id,
					providerId: provider.id,
					name: info.id,
					enabled: false,
					...(info.contextLength ? { contextWindow: info.contextLength } : {}),
				});
			}
			dirty();
		} catch (err) {
			setFetchError(err instanceof Error ? err.message : String(err));
		} finally {
			setFetching(false);
		}
	};

	return (
		<div className={PROVIDER_CARD}>
			<header className="flex items-center justify-between">
				<h3 className="m-0 text-[1rem] font-semibold">{provider.name || provider.id}</h3>
			</header>
			<Field label={t("settings_name")} type="text" value={provider.name} placeholder={provider.id} onInput={(v) => { provider.name = v; dirty(); }} />
			<label className={LABEL}>
				<span>{t("settings_type")}</span>
				<select
					className={CONTROL}
					value={provider.type}
					onClick={(e) => e.stopPropagation()}
					onChange={(e) => { provider.type = (e.target as HTMLSelectElement).value as "openai" | "anthropic"; dirty(); }}
				>
					<option value="openai">{t("settings_provider_type_openai")}</option>
					<option value="anthropic">{t("settings_provider_type_anthropic")}</option>
				</select>
			</label>
			<Field label={t("settings_api_key")} type="password" value={provider.apiKey} placeholder="sk-..." onInput={(v) => { provider.apiKey = v; dirty(); }} />
			<Field label={t("settings_base_url")} type="text" value={provider.baseUrl} placeholder={def?.baseUrl ?? ""} onInput={(v) => { provider.baseUrl = v; dirty(); }} />
			<div className={ACTIONS}>
				<button type="button" disabled={fetching || !provider.apiKey} onClick={() => { void fetchModels(); }}>{t(fetching ? "settings_fetching_models" : "settings_fetch_models")}</button>
				<button type="button" className="provider-delete" onClick={(e) => { e.stopPropagation(); remove(); }}>{t("settings_delete")}</button>
			</div>
			{fetchError && <p className={HINT}>{t("settings_fetch_failed", [fetchError])}</p>}
		</div>
	);
}

function ProvidersGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	const removeProvider = (id: string) => {
		settings.providers = settings.providers.filter((p) => p.id !== id);
		settings.models = settings.models.filter((m) => m.providerId !== id);
		dirty();
	};
	const addProvider = () => {
		const id = `provider-${Date.now()}`;
		settings.providers.push({ id, name: id, type: "openai", apiKey: "", baseUrl: "" });
		dirty();
	};

	return (
		<details className={GROUP} open>
			<summary className={SUMMARY}>{t("settings_providers")}</summary>
			<p className={HINT}>{t("settings_providers_hint")}</p>
			<div className={LIST}>
				{settings.providers.map((p) => (
					<ProviderCard key={p.id} provider={p} settings={settings} remove={() => removeProvider(p.id)} dirty={dirty} />
				))}
			</div>
			<div className={ACTIONS}>
				<button type="button" onClick={addProvider}>{t("settings_add_provider")}</button>
			</div>
		</details>
	);
}

function ModelsGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	const [newModelName, setNewModelName] = useState("");
	const [newModelProvider, setNewModelProvider] = useState(settings.providers[0]?.id ?? "");

	const onAdd = () => {
		const name = newModelName.trim();
		if (!name || !newModelProvider) return;
		const id = `${newModelProvider}:${name}`;
		if (settings.models.some((m) => m.id === id)) return;
		settings.models.push({ id, providerId: newModelProvider, name, enabled: true });
		setNewModelName("");
		dirty();
	};

	const onDelete = (id: string) => {
		settings.models = settings.models.filter((m) => m.id !== id);
		if (settings.subAgentModel === id) settings.subAgentModel = "";
		dirty();
	};

	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_models")}</summary>
			<p className={HINT}>{t("settings_models_hint")}</p>
			<div className={LIST}>
				{settings.models.map((m) => {
					const capKey = m.id;
					const screenshotOn = settings.modelCapabilities[capKey]?.enabledCapabilities.includes("screenshot") ?? false;
					const setScreenshot = (on: boolean) => {
						const entry = settings.modelCapabilities[capKey] ?? { enabledCapabilities: [] };
						entry.enabledCapabilities = on
							? entry.enabledCapabilities.includes("screenshot")
								? entry.enabledCapabilities
								: [...entry.enabledCapabilities, "screenshot"]
							: entry.enabledCapabilities.filter((c) => c !== "screenshot");
						if (entry.enabledCapabilities.length === 0) delete settings.modelCapabilities[capKey];
						else settings.modelCapabilities[capKey] = entry;
						dirty();
					};
					return (
						<div className={`${MODEL_ROW} ${m.enabled ? "" : "opacity-55"}`} key={m.id}>
							<div className={MODEL_HEADER}>
								<label className="flex items-center" title={t(m.enabled ? "settings_disable_model" : "settings_enable_model")}>
									<input
										type="checkbox"
										checked={m.enabled}
										onClick={(e) => e.stopPropagation()}
										onChange={(e) => { m.enabled = (e.target as HTMLInputElement).checked; dirty(); }}
									/>
								</label>
								<code>{m.name}</code>
								<span className={DESC}>{settings.providers.find((p) => p.id === m.providerId)?.name ?? m.providerId}</span>
								<button
									type="button"
									className={DELETE_BTN}
									title={t("settings_delete_model")}
									onClick={(e) => { e.preventDefault(); e.stopPropagation(); onDelete(m.id); }}
								>
									{t("settings_delete")}
								</button>
							</div>
							<div className={`${MODEL_CONTROLS} ${m.enabled ? "" : "pointer-events-none"}`}>
								<CheckRow
									code="screenshot"
									checked={screenshotOn}
									onToggle={setScreenshot}
									desc={toolLabel("screenshot")}
								/>
								<Field
									label={t("settings_context_window")}
									type="number"
									value={String(m.contextWindow ?? "")}
									placeholder={t("settings_context_window_placeholder")}
									onInput={(v) => { m.contextWindow = v ? Number(v) : undefined; dirty(); }}
								/>
								<label className={CONTROL_LABEL}>
									<span>{t("chat_thinking")}</span>
									<select
										className={`${CONTROL} w-full`}
										value={m.reasoning ?? ""}
										onClick={(e) => e.stopPropagation()}
										onChange={(e) => { m.reasoning = (e.target as HTMLSelectElement).value as any || undefined; dirty(); }}
									>
										{REASONING_LEVELS.map((l) => (
											<option key={l.value} value={l.value}>{t(l.label)}</option>
										))}
									</select>
								</label>
							</div>
						</div>
					);
				})}
			</div>
			<div className={`${ACTIONS} flex-wrap`}>
				<div className="flex min-w-0 flex-1 flex-col gap-[6px]">
					<label className={LABEL}>
						<span>{t("settings_add_model")}</span>
						<input
							className={CONTROL}
							type="text"
							value={newModelName}
							placeholder={t("settings_model_name_placeholder")}
							onInput={(e) => setNewModelName((e.target as HTMLInputElement).value)}
							onClick={(e) => e.stopPropagation()}
						/>
					</label>
					<label className={LABEL}>
						<span>{t("settings_provider")}</span>
						<select
							className={CONTROL}
							value={newModelProvider}
							onClick={(e) => e.stopPropagation()}
							onChange={(e) => setNewModelProvider((e.target as HTMLSelectElement).value)}
						>
							{settings.providers.map((p) => (
								<option key={p.id} value={p.id}>{p.name || p.id}</option>
							))}
						</select>
					</label>
				</div>
				<button type="button" onClick={onAdd}>{t("settings_add_model")}</button>
			</div>
		</details>
	);
}

function ContextGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	const cm = settings.contextManagement;

	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_context_group")}</summary>
			<p className={HINT}>{t("settings_context_hint")}</p>
			<CheckRow
				code={t("settings_auto_compress")}
				checked={cm.enabled}
				onToggle={(v) => {
					cm.enabled = v;
					dirty();
				}}
			/>
			<Field
				label={t("settings_trigger_at")}
				type="number"
				value={String(Math.round(cm.thresholdRatio * 100))}
				onInput={(v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n > 0) cm.thresholdRatio = Math.min(n / 100, 1);
					dirty();
				}}
			/>
			<Field
				label={t("settings_keep_turns")}
				type="number"
				value={String(cm.keepTurns)}
				onInput={(v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n >= 1) cm.keepTurns = Math.floor(n);
					dirty();
				}}
			/>
		</details>
	);
}

function SkillsGroup() {
	const [skills, setSkills] = useState<Skill[] | null>(null);
	const { status, ok, fail, failErr } = useOpStatus();

	const refresh = async () => {
		try {
			setSkills(await listSkills());
		} catch (err) {
			failErr(err);
		}
	};

	useEffect(() => {
		void refresh();
	}, []);

	const onImport = async () => {
		const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
		if (!picker) {
			fail(t("settings_err_dir_picker"));
			return;
		}
		try {
			const dir = await picker();
			let skillMd: File | undefined;
			const scripts: Record<string, string> = {};
			const entries = (dir as unknown as { values: () => AsyncIterableIterator<{ kind: string; name: string; getFile: () => Promise<File> }> }).values();
			for await (const entry of entries) {
				if (entry.kind !== "file") continue;
				if (entry.name === "SKILL.md") {
					skillMd = await entry.getFile();
				} else if (!entry.name.startsWith(".")) {
					const file = await entry.getFile();
					scripts[entry.name] = await file.text();
				}
			}
			if (!skillMd) throw new Error(t("settings_err_skill_md_missing"));
			const skill = buildUserSkill(await skillMd.text(), scripts);
			await saveUserSkill(skill);
			ok(t("settings_status_imported", [skill.name]));
			await refresh();
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
			failErr(err);
		}
	};

	const onClawhub = async () => {
		if (!chrome.downloads?.download) {
			fail(t("settings_err_downloads"));
			return;
		}
		let tabUrl: string | undefined;
		try {
			const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
			tabUrl = tab?.url;
		} catch (err) {
			failErr(err);
			return;
		}
		if (!tabUrl) {
			fail(t("settings_err_no_tab_url"));
			return;
		}
		const slug = parseClawHubSlug(tabUrl);
		if (!slug) {
			fail(t("settings_err_not_clawhub"));
			return;
		}
		try {
			const downloadId = await chrome.downloads.download({
				url: `https://clawhub.ai/api/v1/download?slug=${encodeURIComponent(slug)}`,
				filename: `${slug}.zip`,
				conflictAction: "uniquify",
			});
			ok(t("settings_status_downloading", [`${slug}.zip`, String(downloadId)]));
		} catch (err) {
			failErr(err);
		}
	};

	const onToggle = async (name: string, enabled: boolean) => {
		await setSkillEnabled(name, enabled);
		await refresh();
	};

	const onDelete = async (name: string) => {
		await deleteUserSkill(name);
		await refresh();
	};

	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_skills")}</summary>
			<p className={HINT}>{t("settings_skills_hint")}</p>
			<p className="settings-note">{t("settings_skills_note")}</p>
			<div className={ACTIONS}>
				<StatusLine status={status} />
				<button type="button" onClick={() => void onImport()}>
					{t("settings_import_skill")}
				</button>
				<button
					type="button"
					title={t("settings_download_skill_title")}
					onClick={() => void onClawhub()}
				>
					{t("settings_download_skill")}
				</button>
			</div>
			<div className={LIST}>
				{skills === null ? null : skills.length === 0 ? (
					<p>{t("settings_no_skills")}</p>
				) : (
					skills.map((skill) => (
						<CheckRow
							key={skill.name}
							code={skill.name}
							checked={skill.enabled}
							disabled={skill.source === "builtin"}
							onToggle={(v) => void onToggle(skill.name, v)}
						>
							<span className={DESC}>: {t(skill.source === "builtin" ? "settings_builtin" : "settings_user")}</span>
							<span className={DESC}> {skill.description}</span>
							{skill.source === "user" && (
								<button
									type="button"
									className={DELETE_BTN}
									onClick={(e) => {
										e.preventDefault();
										e.stopPropagation();
										void onDelete(skill.name);
									}}
								>
									{t("settings_delete")}
								</button>
							)}
						</CheckRow>
					))
				)}
			</div>
		</details>
	);
}

/** Parse the skill slug from a ClawHub skill page URL (`clawhub.ai/<owner>/skills/<slug>`). */
function parseClawHubSlug(url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (!/^clawhub\.ai$/i.test(parsed.hostname)) return null;
	const match = /\/skills\/([^/?#]+)\/?$/.exec(parsed.pathname);
	if (!match) return null;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return null;
	}
}

function McpServersGroup() {
	const [servers, setServers] = useState<McpServerConfig[] | null>(null);
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [transport, setTransport] = useState<McpTransport>("http");
	const { status, ok, fail, failErr } = useOpStatus();

	const refresh = async () => {
		try {
			setServers(await loadMcpServers());
		} catch (err) {
			failErr(err);
		}
	};

	useEffect(() => {
		void refresh();
	}, []);

	const persist = async (next: McpServerConfig[]) => {
		await saveMcpServers(next);
		setServers(next);
	};

	const onAdd = async () => {
		const trimmedName = name.trim();
		const trimmedUrl = url.trim();
		if (!trimmedName || !trimmedUrl) {
			fail(t("settings_err_enter_name_url"));
			return;
		}
		if (servers?.some((s) => s.name === trimmedName)) {
			fail(t("settings_err_dup_server", [trimmedName]));
			return;
		}
		await persist([...(servers ?? []), { name: trimmedName, url: trimmedUrl, enabled: false, transport }]);
		setName("");
		setUrl("");
		ok(t("settings_status_added", [trimmedName]));
	};

	const onToggle = async (server: McpServerConfig, enabled: boolean) => {
		if (!servers) return;
		await persist(servers.map((s) => (s.name === server.name ? { ...s, enabled } : s)));
	};

	const onDelete = async (server: McpServerConfig) => {
		if (!servers) return;
		await persist(servers.filter((s) => s.name !== server.name));
	};

	const onTest = async (server: McpServerConfig) => {
		ok(t("settings_status_testing", [server.name]));
		const result = await testMcpConnection(server.url, server.transport);
		if (result.ok) {
			ok(t("settings_status_connected", [server.name, result.serverName, String(result.toolCount)]));
		} else {
			fail(t("settings_status_failed", [server.name, result.error]));
		}
	};

	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_mcp")}</summary>
			<p className={HINT}>{t("settings_mcp_hint")}</p>
			<div className={ACTIONS}>
				<StatusLine status={status} />
			</div>
			<Field label={t("settings_name")} type="text" value={name} placeholder="github" onInput={setName} />
			<Field label={t("settings_url")} type="text" value={url} placeholder="https://localhost:3001/mcp" onInput={setUrl} />
			<label className={LABEL}>
				<span>{t("settings_transport")}</span>
				<select
					className={CONTROL}
					value={transport}
					onChange={(e) => setTransport((e.target as HTMLSelectElement).value as McpTransport)}
					onClick={(e) => e.stopPropagation()}
				>
					<option value="http">{t("settings_transport_http")}</option>
					<option value="sse">{t("settings_transport_sse")}</option>
				</select>
			</label>
			<div className={ACTIONS}>
				<button type="button" onClick={() => void onAdd()}>
					{t("settings_add_server")}
				</button>
			</div>
			<div className={LIST}>
				{servers === null ? null : servers.length === 0 ? (
					<p>{t("settings_no_mcp")}</p>
				) : (
					servers.map((server) => (
						<CheckRow
							key={server.name}
							code={server.name}
							checked={server.enabled}
							onToggle={(v) => void onToggle(server, v)}
						>
							<span className={DESC}>: {server.transport}</span>
							<span className={DESC}> {server.url}</span>
							<button
								type="button"
								className={DELETE_BTN}
								title={t("settings_test_title")}
								onClick={(e) => {
									e.preventDefault();
									e.stopPropagation();
									void onTest(server);
								}}
							>
								{t("settings_test")}
							</button>
							<button
								type="button"
								className={DELETE_BTN}
								title={t("settings_delete_server")}
								onClick={(e) => {
									e.preventDefault();
									e.stopPropagation();
									void onDelete(server);
								}}
							>
								{t("settings_delete")}
							</button>
						</CheckRow>
					))
				)}
			</div>
		</details>
	);
}

function LocalToolsGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	const [tools, setTools] = useState<CustomToolMeta[] | null>(null);
	const { status, ok, fail, failErr } = useOpStatus();

	const refresh = async () => {
		try {
			await syncBuiltinTools();
			setTools(await listUserCustomTools());
		} catch (err) {
			failErr(err);
		}
	};

	useEffect(() => {
		void refresh();
	}, []);

	const onNpmPage = async () => {
		try {
			const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
			const url = tab?.url;
			if (!url) throw new Error(t("settings_err_no_active_tab"));
			const m = /npmjs\.com\/package\/([^/?#]+)(?:\/v\/([^/?#]+))?/.exec(url);
			if (!m) throw new Error(t("settings_err_open_npm"));
			const pkg = decodeURIComponent(m[1]);
			const version = m[2] ? `@${m[2]}` : "";
			const base = `https://cdn.jsdelivr.net/npm/${pkg}${version}`;
			const sres = await fetch(`${base}/culiq-tool.js`);
			if (!sres.ok) throw new Error(t("settings_err_not_tool_package", [pkg]));
			const artifact = await sres.text();
			const metas = extractMetaFromArtifact(artifact);
			if (metas.length === 0) throw new Error(t("settings_err_meta", [`${pkg}/culiq-tool.js`]));
			const pkgName = metas[0].name;
			const tools = metas.map((m) => ({
				toolName: m.toolName,
				description: m.description,
				parameters: m.parameters,
				toolIndex: m.toolIndex,
				...(m.executionMode ? { executionMode: m.executionMode } : {}),
			}));
			await saveCustomToolPackage(pkgName, artifact, tools);
			chrome.runtime.sendMessage({ type: "reload_custom_tools" }).catch(() => {});
			ok(t("settings_status_imported_count", [pkgName, String(metas.length)]));
			await refresh();
		} catch (err) {
			failErr(err);
		}
	};

	const onImport = async () => {
		const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
		if (!picker) {
			fail(t("settings_err_dir_picker"));
			return;
		}
		try {
			const dir = await picker();
			let js: string | undefined;
			const entries = (dir as unknown as { values: () => AsyncIterableIterator<{ kind: string; name: string; getFile: () => Promise<File> }> }).values();
			for await (const entry of entries) {
				if (entry.kind === "file" && entry.name === "culiq-tool.js") {
					js = await (await entry.getFile()).text();
					break;
				}
			}
			if (!js) throw new Error(t("settings_err_culiq_tool_missing"));
			const metas = extractMetaFromArtifact(js);
			if (metas.length === 0) throw new Error(t("settings_err_meta", ["culiq-tool.js"]));
			const pkgName = metas[0].name;
			const tools = metas.map((m) => ({
				toolName: m.toolName,
				description: m.description,
				parameters: m.parameters,
				toolIndex: m.toolIndex,
				...(m.executionMode ? { executionMode: m.executionMode } : {}),
			}));
			await saveCustomToolPackage(pkgName, js, tools);
			chrome.runtime.sendMessage({ type: "reload_custom_tools" }).catch(() => {});
			ok(t("settings_status_imported_count", [pkgName, String(metas.length)]));
			await refresh();
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") return;
			failErr(err);
		}
	};

	const onDelete = async (name: string) => {
		await deleteUserCustomTool(name);
		chrome.runtime.sendMessage({ type: "reload_custom_tools" }).catch(() => {});
		await refresh();
	};

	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_custom_tools")}</summary>
			<p className={HINT}>{t("settings_custom_tools_hint")}</p>
			<div className={ACTIONS}>
				<StatusLine status={status} />
				<button type="button" onClick={() => void onNpmPage()}>
					{t("settings_load_npm")}
				</button>
				<button type="button" onClick={() => void onImport()}>
					{t("settings_import_folder")}
				</button>
			</div>
			<div className={LIST}>
				{tools === null ? null : tools.length === 0 ? (
					<p>{t("settings_no_tools")}</p>
				) : (
				tools.map((tool) => (
						<div className="capability" key={tool.toolName}>
							<code>{tool.toolName}</code>
							{tool.name !== tool.toolName && <span className={DESC}> ({tool.name})</span>}
							<span className={DESC}> {tool.description}</span>
							<div className="flex flex-col gap-[2px] flex-shrink-0">
								<button
									type="button"
									className={DELETE_BTN}
									onClick={(e) => {
										e.preventDefault();
										const disabled = settings.disabledTools;
										settings.disabledTools = disabled.includes(tool.toolName)
											? disabled.filter((n) => n !== tool.toolName)
											: [...disabled, tool.toolName];
										dirty();
									}}
								>
									{t(settings.disabledTools.includes(tool.toolName) ? "settings_enable" : "settings_disable")}
								</button>
								{tool.source === "user" ? (
									<button
										type="button"
										className={DELETE_BTN}
										onClick={(e) => {
											e.preventDefault();
											e.stopPropagation();
											void onDelete(tool.name);
										}}
									>
										{t("settings_delete")}
									</button>
								) : (
									<span className={DESC}>{t("settings_builtin_tag")}</span>
								)}
							</div>
						</div>
					))
				)}
			</div>
		</details>
	);
}

function SearchAndSubAgentGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_subagent")}</summary>
			<p className={HINT}>{t("settings_subagent_hint")}</p>
			<label className={LABEL}>
				<span>{t("settings_subagent_model")}</span>
				<select
					className={CONTROL}
					value={settings.subAgentModel}
					onClick={(e) => e.stopPropagation()}
					onChange={(e) => { settings.subAgentModel = (e.target as HTMLSelectElement).value; dirty(); }}
				>
					<option value="">{t("settings_use_main_model")}</option>
					{settings.models.filter((m) => m.enabled).map((m) => (
						<option key={m.id} value={m.id}>
							{settings.providers.find((p) => p.id === m.providerId)?.name ?? m.providerId}: {m.name}
						</option>
					))}
				</select>
			</label>
		</details>
	);
}

function InterfaceGroup({ settings, dirty }: { settings: CuliqSettings; dirty: () => void }) {
	return (
		<details className={GROUP}>
			<summary className={SUMMARY}>{t("settings_interface")}</summary>
			<CheckRow
				code={t("settings_expand_thinking")}
				checked={settings.expandThinking}
				onToggle={(v) => {
					settings.expandThinking = v;
					dirty();
				}}
				desc={t("settings_expand_thinking_desc")}
			/>
			<CheckRow
				code={t("settings_enter_newline")}
				checked={settings.enterNewline}
				onToggle={(v) => {
					settings.enterNewline = v;
					dirty();
				}}
				desc={t("settings_enter_newline_desc")}
			/>
		</details>
	);
}

export function SettingsView() {
	const [settings, setSettings] = useState<CuliqSettings | null>(null);
	const [saveState, setSaveState] = useState<"idle" | "saving" | "ok" | "err">("idle");
	const [saveMsg, setSaveMsg] = useState("");

	useEffect(() => {
		void loadSettings().then(setSettings);
	}, []);

	if (!settings) return null;

	const dirty = () => setSettings({
		...settings,
		providers: settings.providers.map((p) => ({ ...p })),
		models: settings.models.map((m) => ({ ...m })),
	});

	const onSave = async () => {
		setSaveState("saving");
		try {
			await saveSettings(settings);
			setSaveState("ok");
			setSaveMsg(t("settings_saved"));
		} catch (err) {
			setSaveState("err");
			setSaveMsg(err instanceof Error ? err.message : String(err));
		}
	};

	return (
		<>
		<ProvidersGroup settings={settings} dirty={dirty} />
		<ModelsGroup settings={settings} dirty={dirty} />
		<ContextGroup settings={settings} dirty={dirty} />
		<InterfaceGroup settings={settings} dirty={dirty} />
			<SearchAndSubAgentGroup settings={settings} dirty={dirty} />
			<LocalToolsGroup settings={settings} dirty={dirty} />
			<SkillsGroup />
			<McpServersGroup />
			<div className={SAVE_BAR}>
				<span className={`${STATUS} ${saveState === "err" ? "text-danger" : saveState === "ok" ? "text-success" : ""}`}>
					{saveMsg}
				</span>
				<button type="button" disabled={saveState === "saving"} onClick={() => void onSave()}>
					{t("settings_save")}
				</button>
			</div>
		</>
	);
}
