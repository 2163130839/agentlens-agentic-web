import { checkWebsite, explainFinding } from "./checker.js";

let latestReport = null;

function publishReport(report) {
  latestReport = report;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("agentlens:report", { detail: report }));
  return report;
}

export function restoreLatestReport(report) {
  if (report && Array.isArray(report.findings)) latestReport = report;
}

function safeName(value, fallback) {
  const name = typeof value === "string" ? value.trim() : "";
  return name || fallback;
}

export function generateManifest({ brand, network_name, front_man, actions } = {}) {
  const brandName = safeName(brand, "My Agentic Website");
  const networkName = safeName(network_name, "assistant-network");
  const frontAgent = safeName(front_man, "website_assistant");
  const actionNames = (Array.isArray(actions) ? actions : String(actions || "check_site, get_last_report, explain_check, generate_manifest").split(","))
    .map((action) => typeof action === "string" ? action.trim() : "")
    .filter(Boolean);
  const actionTools = actionNames.length ? actionNames : ["check_site", "get_last_report", "explain_check", "generate_manifest"];
  const manifest = {
    brand: brandName,
    networks: [{ name: networkName, front_man: frontAgent, hocon: "./agent-network.json", description: `Agent network for ${brandName}.`, sample_queries: ["Inspect this agent website", "Explain the latest check"] }],
    llm_router: { base_url: "https://api.otari.ai/api/v1", mock: false, byok_router: "https://api.otari.ai/api/v1" },
    peer_policy: { mode: "open", deny_origins: [] },
    allowed_peers: [],
    actions: { version: 1, module: "./site-actions.js", agentTools: actionTools },
    theme: { color_scheme: "light", accent: "coral-teal" },
    deployment: "static",
  };
  const toolboxNames = actionTools.map((action) => action.startsWith("website_") ? action : `website_${action}`);
  const network = {
    metadata: { description: `Agent network for ${brandName}.`, sample_queries: ["Inspect this agent website", "Explain the latest check"] },
    llm_config: { model_name: "alibaba/qwen3.8-flash" },
    max_steps: 8,
    tools: [
      {
        name: frontAgent,
        function: { description: `Help visitors understand ${brandName}'s verified website conformance results.`, parameters: { type: "object", properties: { question: { type: "string", description: "What the visitor wants to know" } }, required: ["question"] } },
        instructions: "Answer only from grounded website_* tool results. Never invent scores or findings. Explain practical fixes clearly and respectfully.",
        tools: [...toolboxNames, "fix_advisor"],
      },
      { name: "fix_advisor", instructions: "Use website_explain_check and website_generate_manifest to explain findings and suggest a conformant repair. Never invent results.", tools: ["website_explain_check", "website_generate_manifest"] },
      ...toolboxNames.map((name) => ({ name, toolbox: name })),
    ],
    sly_data: { rules: ["Never expose secrets, credentials, API keys, or private user data.", "Minimize sensitive data in tool output."] },
  };
  return { manifest, network };
}

export const AgentLensActions = {
  async check_site({ url } = {}) {
    const report = await checkWebsite(url);
    return publishReport(report);
  },
  get_last_report() {
    return latestReport || { message: "No website has been checked in this session." };
  },
  explain_check({ check_id } = {}) {
    return explainFinding(latestReport, check_id);
  },
  generate_manifest(input = {}) {
    return generateManifest(input);
  },
};

if (typeof window !== "undefined") window.AgentLensActions = AgentLensActions;
