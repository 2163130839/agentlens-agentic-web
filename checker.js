const asText = (value) => (typeof value === "string" ? value : "");

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isWebUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function siteBaseUrl(input) {
  const { origin, pathname } = new URL(input);
  if (pathname.endsWith("/")) return `${origin}${pathname}`;
  const lastSlash = pathname.lastIndexOf("/");
  return pathname.slice(lastSlash + 1).includes(".")
    ? `${origin}${pathname.slice(0, lastSlash + 1)}`
    : `${origin}${pathname}/`;
}

function validRouterUrl(value) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function result(id, label, status, summary, advice, snippet = "") {
  return { id, label, status, summary, advice, snippet };
}

function compactError(error) {
  if (!error) return "No readable response was returned.";
  const message = typeof error === "string" ? error : error.message;
  return asText(message).slice(0, 180) || "The resource could not be read.";
}

function readAgentTools(agent) {
  return Array.isArray(agent?.tools)
    ? agent.tools.map((tool) => (typeof tool === "string" ? tool : tool?.name)).filter(Boolean)
    : [];
}

function secretLocations(value, path = "root", found = []) {
  if (typeof value === "string") {
    const patterns = [
      /\b(?:sk|rk)-(?:live|test|proj)?[_-]?[A-Za-z0-9_-]{16,}\b/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\bgh[pousr]_[A-Za-z0-9]{24,}\b/,
      /\b(?:xox[baprs]-)[A-Za-z0-9-]{16,}\b/,
      /\bBearer\s+[A-Za-z0-9._~-]{20,}/i,
      /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{20,}/i,
    ];
    if (patterns.some((pattern) => pattern.test(value))) found.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => secretLocations(item, `${path}[${index}]`, found));
  } else if (isRecord(value)) {
    Object.entries(value).forEach(([key, item]) => {
      const sensitiveField = /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|credential)/i.test(key);
      if (sensitiveField && typeof item === "string" && item.trim() && !/^(?:your[_ -]?(?:api[_ -]?)?key|<[^>]+>|redacted|placeholder)$/i.test(item.trim())) found.push(`${path}.${key}`);
      secretLocations(item, `${path}.${key}`, found);
    });
  }
  return found;
}

export function scanForSecrets(value) {
  return [...new Set(secretLocations(value))];
}

export function evaluateSiteData({ url, manifest, networks = [], links, errors = {} } = {}) {
  const findings = [];
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    parsedUrl = null;
  }

  findings.push(
    parsedUrl?.protocol === "https:"
      ? result("https", "HTTPS", "PASS", "The inspected site uses HTTPS.", "Keep HTTPS enabled for every public agent endpoint.")
      : result("https", "HTTPS", "FAIL", "The site URL is not a valid HTTPS URL.", "Serve the site and its agent files over HTTPS.", "https://your-domain.example/"),
  );

  const manifestReadable = isRecord(manifest);
  if (manifestReadable) {
    findings.push(result("manifest_json", "Manifest JSON", "PASS", "agent-manifest.json was fetched and parsed as JSON.", "Keep the manifest at the site's base path."));
  } else {
    findings.push(result("manifest_json", "Manifest JSON", "FAIL", compactError(errors.manifest) || "The manifest is not a JSON object.", "Publish agent-manifest.json as a JSON object at the site's base path.", '{"brand":"Your agent website","networks":[]}'));
  }

  const manifestShape = manifestReadable && Array.isArray(manifest.networks) && manifest.networks.length > 0 && manifest.networks.every((network) =>
    isRecord(network) && typeof network.name === "string" && network.name.trim() && typeof network.front_man === "string" && network.front_man.trim() && typeof network.hocon === "string" && network.hocon.trim(),
  );
  findings.push(
    manifestShape
      ? result("manifest_shape", "Manifest shape", "PASS", "Every declared network has a name, front_man, and hocon path.", "Keep these three fields populated on every network." )
      : result("manifest_shape", "Manifest shape", manifestReadable ? "FAIL" : "WARN", "The manifest needs at least one network with name, front_man, and hocon.", "Add the required network fields so clients can locate its front agent and network file.", '"networks": [{ "name": "my-network", "front_man": "assistant", "hocon": "./network.json" }]'),
  );

  const manifestError = Boolean(errors.manifest);
  const hasCorsError = typeof errors.corsReadability === "boolean"
    ? errors.corsReadability
    : manifestError || networks.some((entry) => entry.error) || Boolean(errors.links);
  findings.push(
    hasCorsError
      ? result("cors_readability", "Browser readability (CORS)", "FAIL", "One or more required files could not be read by browser fetch; this can indicate missing CORS headers or a missing file.", "Allow cross-origin GET requests for agent-manifest.json, each network file, and links.json. Confirm the files also return successfully.", "Access-Control-Allow-Origin: *")
      : result("cors_readability", "Browser readability (CORS)", "PASS", "The manifest, network files, and links.json are readable by browser fetch.", "Keep the same CORS policy on all public agent files."),
  );

  const parsedNetworks = networks.filter((entry) => isRecord(entry.data));
  const networkParseGood = manifestShape && parsedNetworks.length === manifest.networks.length;
  findings.push(
    networkParseGood
      ? result("network_parse", "Network JSON", "PASS", `Parsed ${parsedNetworks.length} network file${parsedNetworks.length === 1 ? "" : "s"} as JSON objects.`, "Keep each hocon target publicly readable JSON." )
      : result("network_parse", "Network JSON", manifestShape ? "FAIL" : "WARN", parsedNetworks.length ? "Some declared network files were not readable JSON objects." : "No declared network file could be validated.", "Fix each hocon path and publish valid JSON at that path.", '"hocon": "./agent-network.json"'),
  );

  const allAgentEntries = parsedNetworks.flatMap((entry) => Array.isArray(entry.data.tools) ? entry.data.tools.filter((tool) => isRecord(tool) && typeof tool.name === "string" && !tool.toolbox) : []);
  const agentNames = allAgentEntries.map((agent) => agent.name);
  const uniqueAgents = agentNames.length > 0 && new Set(agentNames).size === agentNames.length;
  findings.push(
    uniqueAgents
      ? result("agents_unique", "Agent names", "PASS", "Agent names are present and unique across the readable network files.", "Use a unique name for each agent in every network." )
      : result("agents_unique", "Agent names", "FAIL", agentNames.length ? "At least two agent entries share a name." : "No named agent entries were found.", "Give every agent a stable, unique name.", '{"name":"assistant","instructions":"..."}'),
  );

  const declaredFronts = manifestReadable && Array.isArray(manifest.networks) ? manifest.networks : [];
  const frontExists = declaredFronts.length > 0 && declaredFronts.every((declared) => {
    const networkEntry = networks.find((entry) => entry.declared?.name === declared.name);
    return networkEntry?.data?.tools?.some((tool) => isRecord(tool) && tool.name === declared.front_man && !tool.toolbox);
  });
  findings.push(
    frontExists
      ? result("front_agent", "Front agent", "PASS", "Every front_man name resolves to an agent in its network.", "Keep front_man synchronized with the named agent entry." )
      : result("front_agent", "Front agent", "FAIL", "At least one front_man does not resolve to an agent in its network.", "Match each network's front_man value to an agent name in that network.", '"front_man": "assistant"'),
  );

  const allAgentsHaveInstructions = allAgentEntries.length > 0 && allAgentEntries.every((agent) => typeof agent.instructions === "string" && agent.instructions.trim().length > 0);
  findings.push(
    allAgentsHaveInstructions
      ? result("instructions", "Agent instructions", "PASS", "Every discovered agent has non-empty instructions.", "Give each agent concise, explicit operating instructions." )
      : result("instructions", "Agent instructions", "FAIL", "One or more discovered agents are missing instructions.", "Add non-empty instructions to every agent entry.", '"instructions": "Use verified website tool results and explain limitations."'),
  );

  const referenceProblems = [];
  let sawFront = false;
  for (const declared of declaredFronts) {
    const networkEntry = networks.find((entry) => entry.declared?.name === declared.name);
    const network = networkEntry?.data;
    const front = network?.tools?.find((tool) => tool?.name === declared.front_man && !tool.toolbox);
    if (!front) continue;
    sawFront = true;
    const names = new Set((Array.isArray(network.tools) ? network.tools : []).map((tool) => tool?.name).filter(Boolean));
    for (const reference of readAgentTools(front)) {
      if (names.has(reference)) continue;
      let resolvableRemote = false;
      try {
        const refUrl = new URL(reference);
        if (refUrl.protocol === "mcp:") resolvableRemote = Boolean(refUrl.hostname);
        else if (refUrl.protocol === "https:" || refUrl.protocol === "http:") {
          const peers = Array.isArray(manifest?.allowed_peers) ? manifest.allowed_peers : [];
          resolvableRemote = peers.some((peer) => {
            try { return new URL(peer).origin === refUrl.origin; } catch { return false; }
          });
        }
      } catch {
        resolvableRemote = false;
      }
      if (!resolvableRemote && !manifest?.actions?.agentTools?.includes(reference)) referenceProblems.push(`${declared.name}: ${reference}`);
    }
  }
  findings.push(
    sawFront && referenceProblems.length === 0
      ? result("tool_references", "Tool references", "PASS", "Front-agent tool references resolve to network entries, declared actions, MCP endpoints, or allowed peers.", "Keep referenced agent and toolbox names synchronized." )
      : result("tool_references", "Tool references", "FAIL", referenceProblems.length ? `Unresolved references: ${referenceProblems.slice(0, 3).join(", ")}.` : "No front-agent tool list could be checked.", "Add each referenced tool to the network, declare it in actions.agentTools, or authorize its peer origin.", '"tools": ["website_check_site", "fix_advisor"]'),
  );

  const frontInstructions = declaredFronts.map((declared) => {
    const network = networks.find((entry) => entry.declared?.name === declared.name)?.data;
    return network?.tools?.find((tool) => tool?.name === declared.front_man && !tool.toolbox)?.instructions || "";
  }).join(" ");
  const grounded = /ground|verified|website_/i.test(frontInstructions) && /website_(?:check_site|get_last_report|explain_check)/i.test(frontInstructions);
  findings.push(
    grounded
      ? result("grounded_capability", "Grounded capability", "PASS", "Front-agent instructions tie claims to website inspection tool results.", "Continue to prohibit invented scores and unsupported findings." )
      : result("grounded_capability", "Grounded capability", "WARN", "Grounding instructions are not explicit or do not mention inspection tools.", "Tell the front agent to use website tool results as its only source for scores and findings.", '"instructions": "Use only grounded website_* tool results; never invent scores."'),
  );

  const peerPolicyGood = isRecord(manifest?.peer_policy)
    && typeof manifest.peer_policy.mode === "string"
    && manifest.peer_policy.mode.trim().length > 0
    && Array.isArray(manifest.peer_policy.deny_origins)
    && manifest.peer_policy.deny_origins.every(isWebUrl)
    && Array.isArray(manifest?.allowed_peers)
    && manifest.allowed_peers.every(isWebUrl);
  findings.push(
    peerPolicyGood
      ? result("peer_policy", "Peer policy", "PASS", "Peer policy and allowed_peers are explicitly declared.", "Review allowed origins before enabling peer discovery." )
      : result("peer_policy", "Peer policy", "FAIL", "peer_policy.mode, peer_policy.deny_origins, and allowed_peers must be declared.", "Publish an explicit peer policy and allowed peer list.", '"peer_policy": { "mode": "open", "deny_origins": [] },\n"allowed_peers": []'),
  );

  const router = manifest?.llm_router;
  const routerGood = isRecord(router) && validRouterUrl(router.base_url) && typeof router.mock === "boolean" && validRouterUrl(router.byok_router);
  findings.push(
    routerGood
      ? result("llm_router_byok", "LLM router / BYOK", "PASS", "The manifest declares HTTPS router and BYOK endpoints with an explicit mock setting.", "Use HTTPS endpoints and let each visitor provide their own key." )
      : result("llm_router_byok", "LLM router / BYOK", "FAIL", "An HTTPS base_url, boolean mock flag, and HTTPS byok_router are required.", "Declare a secure router and an explicit bring-your-own-key endpoint.", '"llm_router": { "base_url": "https://router.example/v1", "mock": false, "byok_router": "https://router.example/v1" }'),
  );

  const slyRules = parsedNetworks.map((entry) => entry.data.sly_data);
  const slyGood = slyRules.length > 0 && slyRules.every((rules) => {
    const nonEmpty = Array.isArray(rules) ? rules.length > 0 : isRecord(rules) && Object.keys(rules).length > 0;
    return nonEmpty && /secret|credential|private|sensitive|sly_data/.test(JSON.stringify(rules).toLowerCase());
  });
  findings.push(
    slyGood
      ? result("sly_data", "sly_data rules", "PASS", "The network declares non-empty rules covering sensitive or private data.", "Keep rules explicit about minimizing, protecting, and not exposing sensitive data." )
      : result("sly_data", "sly_data rules", "WARN", "No explicit sly_data rules protecting sensitive data were found.", "Add a network-level sly_data policy that prevents disclosure of credentials and private data.", '"sly_data": { "rules": ["Never expose secrets, credentials, or private user data."] }'),
  );

  const scanned = [manifest, ...parsedNetworks.map((entry) => entry.data), links].filter((value) => value !== undefined && value !== null);
  const secretPaths = scanned.flatMap((value, index) => scanForSecrets(value).map((path) => `document ${index + 1}${path === "root" ? "" : path.slice(4)}`));
  findings.push(
    secretPaths.length === 0
      ? result("secrets_scan", "Secret scan", "PASS", "No obvious embedded API keys or credentials were detected.", "Keep credentials out of public JSON and rotate any accidentally published key." )
      : result("secrets_scan", "Secret scan", "FAIL", `Key-like material was detected in ${secretPaths.length} location${secretPaths.length === 1 ? "" : "s"}; values are intentionally hidden.`, "Remove the credential from public files and rotate it immediately.", "# Remove the exposed value; store credentials server-side or let users provide BYOK.") ,
  );

  const linksGood = isRecord(links) && links.version === 1 && isRecord(links.networks);
  findings.push(
    linksGood
      ? result("links_json", "links.json", "PASS", "links.json is readable and has the expected version and networks object.", "Keep links.json public and valid JSON." )
      : result("links_json", "links.json", errors.links ? "FAIL" : "WARN", errors.links ? "links.json could not be read." : "links.json is missing the version 1 networks object.", "Publish /links.json with version 1 and a networks object.", '{"version":1,"networks":{}}'),
  );

  const weights = { PASS: 1, WARN: 0.5, FAIL: 0 };
  const score = Math.round((findings.reduce((total, finding) => total + weights[finding.status], 0) / findings.length) * 100);
  return {
    url: parsedUrl?.href || asText(url),
    checkedAt: new Date().toISOString(),
    score,
    status: findings.some((finding) => finding.status === "FAIL") ? "needs attention" : findings.some((finding) => finding.status === "WARN") ? "review recommended" : "conformant",
    findings,
  };
}

async function fetchJson(url, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { Accept: "application/json" }, mode: "cors" });
  } catch (error) {
    return { error: compactError(error), readable: false };
  }
  if (!response.ok) {
    return { error: `HTTP ${response.status} ${response.statusText}`.trim(), readable: true };
  }
  try {
    return { data: await response.json(), readable: true };
  } catch (error) {
    return { error: `Response was not valid JSON: ${compactError(error)}`, readable: true, parseError: true };
  }
}

export async function checkWebsite(inputUrl, fetchImpl = globalThis.fetch) {
  let target;
  try {
    target = new URL(inputUrl);
  } catch {
    return evaluateSiteData({ url: inputUrl, errors: { manifest: "Enter a complete website URL, including https://.", corsReadability: false } });
  }
  if (!isWebUrl(target.href)) return evaluateSiteData({ url: target.href, errors: { manifest: "Only HTTP and HTTPS URLs can be inspected.", corsReadability: false } });
  const baseUrl = siteBaseUrl(target);
  const manifestUrl = new URL("agent-manifest.json", baseUrl).href;
  const linksUrl = new URL("links.json", baseUrl).href;
  const [manifestResult, linksResult] = await Promise.all([fetchJson(manifestUrl, fetchImpl), fetchJson(linksUrl, fetchImpl)]);
  const manifest = manifestResult.data;
  const declarations = isRecord(manifest) && Array.isArray(manifest.networks) ? manifest.networks : [];
  const networkResults = await Promise.all(declarations.map(async (declared) => {
    if (!isRecord(declared) || typeof declared.hocon !== "string") return { declared, error: "Network hocon path is missing." };
    let networkUrl;
    try {
      networkUrl = new URL(declared.hocon, baseUrl).href;
      if (!isWebUrl(networkUrl)) throw new Error("Only HTTP and HTTPS network files can be fetched.");
    } catch {
      return { declared, error: "Network hocon path is not a valid URL." };
    }
    const fetched = await fetchJson(networkUrl, fetchImpl);
    return { declared, url: networkUrl, ...fetched };
  }));
  return evaluateSiteData({
    url: baseUrl,
    manifest,
    networks: networkResults,
    links: linksResult.data,
    errors: {
      manifest: manifestResult.error,
      links: linksResult.error,
      corsReadability: [manifestResult, linksResult, ...networkResults].some((entry) => entry.readable === false),
    },
  });
}

export function explainFinding(report, checkId) {
  const finding = report?.findings?.find((item) => item.id === checkId);
  if (!finding) return { error: `No check named ${checkId} exists in the latest report.` };
  return { id: finding.id, label: finding.label, status: finding.status, summary: finding.summary, advice: finding.advice, snippet: finding.snippet };
}
