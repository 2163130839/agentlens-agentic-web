import { AgentLensActions, restoreLatestReport } from "./site-actions.js";
import { scanForSecrets, siteBaseUrl } from "./checker.js";

const HISTORY_KEY = "agentlens:check-history";
const SETTINGS_KEY = "agentlens:byok";
const providers = {
  otari: { url: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash" },
  openai: { url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  openrouter: { url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
};

const byId = (id) => document.getElementById(id);
const checkForm = byId("check-form");
const checkButton = byId("check-button");
const resultsPanel = byId("results");
const historySection = byId("history-section");
const findingsList = byId("findings-list");
const chatMessages = byId("chat-messages");
const chatForm = byId("chat-form");
const chatInput = byId("chat-input");
const settingsPanel = byId("settings-panel");
const peerDialog = byId("peer-consent");
let currentReport = null;
let generatedFiles = null;
let pendingPeerUrl = null;
let appManifest = null;
let appNetwork = null;
let conversation = [];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function safeLocalStorageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function safeLocalStorageSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function readHistory() {
  try {
    const parsed = JSON.parse(safeLocalStorageGet(HISTORY_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => item && Array.isArray(item.findings)).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveHistory(report) {
  const history = [report, ...readHistory().filter((item) => item.checkedAt !== report.checkedAt)].slice(0, 8);
  safeLocalStorageSet(HISTORY_KEY, JSON.stringify(history));
  renderHistory(history);
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function renderHistory(history = readHistory()) {
  historySection.hidden = history.length === 0;
  byId("history-list").replaceChildren();
  for (const report of history) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    button.innerHTML = `<span>${escapeHtml(report.score)}</span><span>${escapeHtml(report.url || "Unknown site")}</span>`;
    button.title = `Open report from ${formatTime(report.checkedAt)}`;
    button.addEventListener("click", () => renderReport(report, false));
    byId("history-list").append(button);
  }
}

function renderReport(report, persist = true) {
  currentReport = report;
  restoreLatestReport(report);
  resultsPanel.hidden = false;
  byId("score-value").textContent = String(report.score ?? "—");
  byId("score-title").textContent = report.status === "conformant" ? "A good agentic foundation." : report.status === "review recommended" ? "A few things to review." : "Here’s where to start.";
  byId("report-site").textContent = report.url || "No site URL available";
  byId("checked-time").textContent = formatTime(report.checkedAt);
  byId("score-meter-fill").style.width = `${Math.max(0, Math.min(100, Number(report.score) || 0))}%`;
  byId("score-meter-fill").style.background = report.score >= 80 ? "var(--teal)" : report.score >= 50 ? "#c99c3e" : "var(--coral)";
  findingsList.replaceChildren();
  for (const finding of report.findings || []) {
    const row = document.createElement("article");
    row.className = "finding";
    const status = String(finding.status || "WARN").toUpperCase();
    const symbols = { PASS: "✓", WARN: "!", FAIL: "×" };
    const snippet = finding.snippet
      ? `<button class="snippet-button" type="button" aria-label="Copy fix snippet for ${escapeHtml(finding.label)}">${escapeHtml(finding.snippet)} <span aria-hidden="true">⧉</span></button>`
      : "";
    row.innerHTML = `<div class="finding-name"><span class="status-pill status-${escapeHtml(status)}">${symbols[status] || "·"}</span>${escapeHtml(finding.label)}</div><div class="finding-summary">${escapeHtml(finding.summary)}</div><div class="finding-advice">${escapeHtml(finding.advice)}${snippet}</div>`;
    const copyButton = row.querySelector(".snippet-button");
    if (copyButton) copyButton.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(finding.snippet);
        copyButton.innerHTML = `${escapeHtml(finding.snippet)} <span aria-hidden="true">✓</span>`;
      } catch {
        copyButton.title = "Clipboard unavailable; select and copy this visible snippet manually.";
      }
    });
    findingsList.append(row);
  }
  resultsPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  if (persist) saveHistory(report);
}

window.addEventListener("agentlens:report", (event) => renderReport(event.detail));

checkForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = byId("site-url").value.trim();
  checkButton.disabled = true;
  checkButton.innerHTML = "Inspecting…";
  try {
    await AgentLensActions.check_site({ url });
  } catch {
    const fallback = {
      url,
      checkedAt: new Date().toISOString(),
      score: 0,
      status: "needs attention",
      findings: [{ id: "checker_error", label: "Inspection", status: "FAIL", summary: "The inspection could not complete in this browser.", advice: "Check the URL and try again. Browser CORS settings can block cross-origin fetches.", snippet: "Allow browser GET requests to the public JSON files." }],
    };
    renderReport(fallback);
  } finally {
    checkButton.disabled = false;
    checkButton.innerHTML = 'Inspect site <span aria-hidden="true">→</span>';
  }
});

function downloadText(filename, text, mime = "application/json") {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

byId("download-report").addEventListener("click", () => {
  if (!currentReport) return;
  const lines = [
    "# AgentLens inspection report",
    "",
    `- **Site:** ${currentReport.url || "Unknown"}`,
    `- **Score:** ${currentReport.score}/100 (${currentReport.status})`,
    `- **Checked:** ${formatTime(currentReport.checkedAt)}`,
    "",
    "## Findings",
    ...currentReport.findings.flatMap((finding) => [
      `### ${finding.status} — ${finding.label}`,
      finding.summary,
      `**Suggested fix:** ${finding.advice}`,
      ...(finding.snippet ? ["", "```", finding.snippet, "```"] : []),
      "",
    ]),
  ];
  downloadText("agentlens-report.md", lines.join("\n"), "text/markdown");
});

byId("clear-history").addEventListener("click", () => {
  try { localStorage.removeItem(HISTORY_KEY); } catch {}
  renderHistory([]);
});

function pretty(value) { return JSON.stringify(value, null, 2); }

byId("generator-form").addEventListener("submit", (event) => {
  event.preventDefault();
  generatedFiles = AgentLensActions.generate_manifest({
    brand: byId("gen-brand").value,
    network_name: byId("gen-network").value,
    front_man: byId("gen-front").value,
    actions: byId("gen-actions").value,
  });
  byId("generator-status").textContent = `Generated a manifest for “${byId("gen-brand").value.trim()}”. The network file is linked at ./agent-network.json.`;
  byId("download-manifest").disabled = false;
  byId("download-network").disabled = false;
});

byId("download-manifest").addEventListener("click", () => {
  if (generatedFiles) downloadText("agent-manifest.json", pretty(generatedFiles.manifest));
});
byId("download-network").addEventListener("click", () => {
  if (generatedFiles) downloadText("agent-network.json", pretty(generatedFiles.network));
});

function readSettings() {
  try {
    const value = JSON.parse(safeLocalStorageGet(SETTINGS_KEY) || "null");
    if (!value || typeof value.baseUrl !== "string" || typeof value.model !== "string" || typeof value.key !== "string") return null;
    return value;
  } catch {
    return null;
  }
}

function updateKeyStatus() {
  const settings = readSettings();
  const status = byId("key-status");
  const note = byId("settings-note");
  if (settings?.key) {
    status.innerHTML = '<span class="status-dot" style="background:#6aaf8e"></span> Model ready · key stored in this browser';
    if (note) note.textContent = `Setup saved. The key is sent only to ${safeOrigin(settings.baseUrl)}.`;
  } else {
    status.innerHTML = '<span class="status-dot"></span> No model key configured';
    if (note) note.textContent = "Choose a provider and add your key to enable chat.";
  }
}

function safeOrigin(value) {
  try { return new URL(value).origin; } catch { return "the configured router"; }
}

function showSettings() {
  const settings = readSettings();
  const provider = settings?.provider || "otari";
  byId("provider-select").value = provider;
  const preset = providers[provider];
  byId("router-url").value = settings?.baseUrl || preset?.url || appManifest?.llm_router?.byok_router || "";
  byId("model-name").value = settings?.model || preset?.model || appNetwork?.llm_config?.model_name || "";
  byId("api-key").value = "";
  if (settings?.key) byId("settings-note").textContent = `A key is saved for ${safeOrigin(settings.baseUrl)}. Leave the key blank to keep it.`;
  settingsPanel.hidden = false;
  byId("api-key").focus();
}

byId("open-settings").addEventListener("click", showSettings);
byId("inline-settings").addEventListener("click", showSettings);
settingsPanel.querySelectorAll("[data-close-settings]").forEach((element) => element.addEventListener("click", () => { settingsPanel.hidden = true; }));
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !settingsPanel.hidden) settingsPanel.hidden = true; });

byId("provider-select").addEventListener("change", (event) => {
  const preset = providers[event.target.value];
  if (!preset) return;
  byId("router-url").value = preset.url;
  byId("model-name").value = preset.model;
});

byId("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const existing = readSettings();
  const baseUrl = byId("router-url").value.trim().replace(/\/+$/, "");
  const model = byId("model-name").value.trim();
  const key = byId("api-key").value.trim() || existing?.key || "";
  let parsed;
  try { parsed = new URL(baseUrl); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "https:") {
    byId("settings-note").textContent = "Enter a complete HTTPS router URL.";
    return;
  }
  if (!model || !key) {
    byId("settings-note").textContent = "Add a model name and API key before saving.";
    return;
  }
  const settings = { provider: byId("provider-select").value, baseUrl, model, key };
  if (!safeLocalStorageSet(SETTINGS_KEY, JSON.stringify(settings))) {
    byId("settings-note").textContent = "Browser storage is unavailable; the setup could not be saved.";
    return;
  }
  byId("api-key").value = "";
  updateKeyStatus();
  settingsPanel.hidden = true;
});

byId("delete-setup").addEventListener("click", () => {
  try { localStorage.removeItem(SETTINGS_KEY); } catch {}
  byId("api-key").value = "";
  updateKeyStatus();
  byId("settings-note").textContent = "Saved setup deleted from this browser.";
});

const toolSchemas = [
  { type: "function", function: { name: "website_check_site", description: "Fetch and inspect a public agentic website URL. This updates the visible results.", parameters: { type: "object", properties: { url: { type: "string", description: "Website URL, including https://" } }, required: ["url"] } } },
  { type: "function", function: { name: "website_get_last_report", description: "Return the latest measured inspection report.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
  { type: "function", function: { name: "website_explain_check", description: "Explain one finding from the latest report.", parameters: { type: "object", properties: { check_id: { type: "string", description: "Finding id from the latest report" } }, required: ["check_id"] } } },
  { type: "function", function: { name: "website_generate_manifest", description: "Generate starter manifest and network JSON objects.", parameters: { type: "object", properties: { brand: { type: "string" }, network_name: { type: "string" }, front_man: { type: "string" }, actions: { type: "string" } } } } },
  { type: "function", function: { name: "fix_advisor", description: "Ask the repair advisor to explain a finding or shape a fix using grounded tools.", parameters: { type: "object", properties: { question: { type: "string" }, check_id: { type: "string" } }, required: ["question"] } } },
];

function appendChatMessage(role, text) {
  const element = document.createElement("div");
  element.className = `message ${role === "user" ? "user-message" : "assistant-message"}`;
  if (role !== "user") {
    const kicker = document.createElement("span");
    kicker.className = "message-kicker";
    kicker.textContent = "AGENTLENS";
    element.append(kicker);
  }
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  element.append(paragraph);
  chatMessages.append(element);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function setTrace(message) {
  const trace = byId("trace-log");
  trace.replaceChildren();
  const label = document.createElement("span");
  label.textContent = "TRACE";
  const detail = document.createElement("span");
  detail.textContent = message;
  trace.append(label, detail);
}

async function chatCompletion(settings, messages, tools) {
  let routerUrl;
  try { routerUrl = new URL(settings.baseUrl); } catch { routerUrl = null; }
  if (!routerUrl || routerUrl.protocol !== "https:") throw new Error("For safety, your API key is sent only to an HTTPS router.");
  const endpoint = `${settings.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.key}` },
      body: JSON.stringify({ model: settings.model, messages, tools, tool_choice: "auto" }),
    });
  } catch {
    throw new Error("The router could not be reached. Check the URL and whether it allows browser requests (CORS). Your key was not added to the trace.");
  }
  if (!response.ok) throw new Error(`The router returned HTTP ${response.status}. Check your model setup and key.`);
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The router response was not valid JSON."); }
  const message = payload?.choices?.[0]?.message;
  if (!message) throw new Error("The router returned no assistant message.");
  return message;
}

function parseToolArguments(raw) {
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}

function localAction(name, args) {
  const action = name.startsWith("website_") ? name.slice("website_".length) : name;
  const handler = AgentLensActions[action];
  return typeof handler === "function" ? handler(args) : { error: `Unsupported local action: ${name}` };
}

async function callAdvisor(settings, argumentsValue, traceSteps) {
  const advisor = appNetwork?.tools?.find((tool) => tool.name === "fix_advisor" && !tool.toolbox);
  const instructions = advisor?.instructions || "Explain findings from the supplied inspection data only. Never invent results.";
  const allowedNames = new Set(["website_explain_check", "website_generate_manifest"]);
  const tools = toolSchemas.filter((tool) => allowedNames.has(tool.function.name));
  const messages = [
    { role: "system", content: instructions },
    { role: "user", content: `Visitor request: ${String(argumentsValue.question || "Explain the requested repair.")}\nFinding id: ${String(argumentsValue.check_id || "not supplied")}` },
  ];
  for (let step = 0; step < 4; step += 1) {
    const response = await chatCompletion(settings, messages, tools);
    const calls = Array.isArray(response.tool_calls) ? response.tool_calls : [];
    if (!calls.length) return response.content || "The repair advisor did not return text.";
    messages.push({ role: "assistant", content: response.content || null, tool_calls: calls });
    for (const call of calls) {
      const name = call.function?.name || "";
      const args = parseToolArguments(call.function?.arguments);
      if (!allowedNames.has(name)) {
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "The repair advisor may use only its two declared tools." }) });
        continue;
      }
      traceSteps.push(`Advisor tool · ${name}`);
      setTrace(`Advisor tool · ${name} · router ${safeOrigin(settings.baseUrl)}`);
      const output = await localAction(name, args);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) });
    }
  }
  return "The repair advisor reached its four-step limit. Ask a more specific follow-up.";
}

async function runChat(userText) {
  const settings = readSettings();
  if (!settings?.key) {
    appendChatMessage("assistant", "Add your API key in AI model settings to chat. No request was sent.");
    setTrace("No router call · add your API key in AI model settings");
    showSettings();
    return;
  }
  const frontAgent = appNetwork?.tools?.find((tool) => tool.name === "agentlens_assistant" && !tool.toolbox);
  const systemPrompt = `${frontAgent?.instructions || "Use grounded website tool results only. Never invent scores or findings."}\n\nThis interface executes website tools locally. Do not request, repeat, or expose API keys. If a site is requested, use website_check_site first.`;
  conversation.push({ role: "user", content: userText });
  const messages = [{ role: "system", content: systemPrompt }, ...conversation];
  const traceSteps = ["Agent · agentlens_assistant"];
  for (let step = 0; step < 8; step += 1) {
    setTrace(`Router · ${safeOrigin(settings.baseUrl)} · step ${step + 1}/8`);
    const response = await chatCompletion(settings, messages, toolSchemas);
    const calls = Array.isArray(response.tool_calls) ? response.tool_calls : [];
    if (!calls.length) {
      const content = response.content || "I don’t have a response to show yet. Try asking a more specific question.";
      conversation.push({ role: "assistant", content });
      setTrace(traceSteps.length ? `${traceSteps.join(" → ")} · router ${safeOrigin(settings.baseUrl)}` : `Router · ${safeOrigin(settings.baseUrl)}`);
      return content;
    }
    messages.push({ role: "assistant", content: response.content || null, tool_calls: calls });
    for (const call of calls) {
      const name = call.function?.name || "";
      const args = parseToolArguments(call.function?.arguments);
      traceSteps.push(`Tool · ${name}`);
      setTrace(`Tool · ${name} · router ${safeOrigin(settings.baseUrl)}`);
      let output;
      if (name === "fix_advisor") {
        traceSteps.push("Advisor · fix_advisor");
        output = await callAdvisor(settings, args, traceSteps);
      } else {
        output = await localAction(name, args);
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: typeof output === "string" ? output : JSON.stringify(output) });
    }
  }
  const limited = "I reached the eight-step limit. You can ask me to continue with a narrower question.";
  conversation.push({ role: "assistant", content: limited });
  setTrace(`${traceSteps.join(" → ")} · reached 8-step limit`);
  return limited;
}

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = chatInput.value.trim();
  if (!text || byId("chat-send").disabled) return;
  chatInput.value = "";
  if (scanForSecrets(text).length) {
    appendChatMessage("assistant", "I didn’t send that message because it looks like it contains a credential. Remove it and ask again.");
    setTrace("Message blocked · possible credential detected");
    return;
  }
  appendChatMessage("user", text);
  byId("chat-send").disabled = true;
  try {
    const answer = await runChat(text);
    if (readSettings()?.key) appendChatMessage("assistant", answer);
  } catch (error) {
    appendChatMessage("assistant", error.message || "The model request failed. Check your setup and try again.");
    setTrace(`Request stopped · router ${safeOrigin(readSettings()?.baseUrl || "")}`);
  } finally {
    byId("chat-send").disabled = false;
    chatInput.focus();
  }
});

async function loadPeerManifest(url) {
  const result = byId("peer-result");
  result.hidden = false;
  result.textContent = "Requesting the public manifest…";
  try {
    const manifestUrl = new URL("agent-manifest.json", siteBaseUrl(url)).href;
    const response = await fetch(manifestUrl, { headers: { Accept: "application/json" }, mode: "cors" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json();
    if (!Array.isArray(manifest.networks)) throw new Error("The manifest has no networks list.");
    result.replaceChildren();
    const heading = document.createElement("strong");
    heading.textContent = `${manifest.brand || url.origin} · ${manifest.networks.length} network${manifest.networks.length === 1 ? "" : "s"}`;
    const list = document.createElement("ul");
    for (const network of manifest.networks) {
      const item = document.createElement("li");
      item.textContent = `${network.name || "Unnamed network"} — front agent: ${network.front_man || "not declared"}`;
      list.append(item);
    }
    result.append(heading, list);
  } catch (error) {
    result.textContent = `Discovery could not read the manifest (${error.message}). The peer may be offline or may not allow browser CORS requests.`;
  }
}

byId("peer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  let url;
  try { url = new URL(byId("peer-url").value.trim()); } catch {
    byId("peer-result").hidden = false;
    byId("peer-result").textContent = "Enter a complete peer URL, including https://.";
    return;
  }
  if (url.protocol !== "https:") {
    byId("peer-result").hidden = false;
    byId("peer-result").textContent = "Peer discovery requires an HTTPS origin.";
    return;
  }
  url.hash = "";
  pendingPeerUrl = url;
  byId("consent-origin").textContent = url.origin;
  byId("consent-confirm").checked = false;
  peerDialog.showModal();
});

byId("consent-go").addEventListener("click", (event) => {
  if (!byId("consent-confirm").checked) {
    event.preventDefault();
    byId("consent-confirm").focus();
  }
});

peerDialog.addEventListener("close", () => {
  if (peerDialog.returnValue === "confirm" && byId("consent-confirm").checked && pendingPeerUrl) void loadPeerManifest(pendingPeerUrl);
  pendingPeerUrl = null;
});

async function loadConformanceFiles() {
  try {
    const manifestResponse = await fetch("./agent-manifest.json");
    if (manifestResponse.ok) appManifest = await manifestResponse.json();
    const networkDeclaration = appManifest?.networks?.find((network) => network.name === "agentlens") || appManifest?.networks?.[0];
    if (networkDeclaration?.hocon) {
      const networkResponse = await fetch(new URL(networkDeclaration.hocon, window.location.href));
      if (networkResponse.ok) appNetwork = await networkResponse.json();
    }
  } catch {
    appManifest = null;
    appNetwork = null;
  }
  if (appManifest?.llm_router?.byok_router) {
    const settings = readSettings();
    if (!settings) {
      providers.otari.url = appManifest.llm_router.byok_router;
      byId("router-url").value = providers.otari.url;
    }
  }
}

renderHistory();
restoreLatestReport(readHistory()[0]);
updateKeyStatus();
void loadConformanceFiles();
