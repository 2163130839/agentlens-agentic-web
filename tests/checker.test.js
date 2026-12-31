import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkWebsite, evaluateSiteData, scanForSecrets, siteBaseUrl } from "../checker.js";
import { generateManifest } from "../site-actions.js";

function conformantFixture() {
  const manifest = {
    brand: "Example",
    networks: [{ name: "example", front_man: "assistant", hocon: "./network.json" }],
    llm_router: { base_url: "https://router.example/v1", mock: false, byok_router: "https://router.example/v1" },
    peer_policy: { mode: "open", deny_origins: [] },
    allowed_peers: [],
    actions: { agentTools: ["check_site"] },
  };
  const network = {
    tools: [
      { name: "assistant", instructions: "Use grounded website_check_site results; never invent scores.", tools: ["website_check_site", "fix_advisor"] },
      { name: "fix_advisor", instructions: "Explain findings with website_explain_check.", tools: ["website_explain_check"] },
      { name: "website_check_site", toolbox: "website_check_site" },
      { name: "website_explain_check", toolbox: "website_explain_check" },
    ],
    sly_data: { rules: ["Never expose secrets or private data."] },
  };
  return {
    url: "https://example.test/",
    manifest,
    networks: [{ declared: manifest.networks[0], url: "https://example.test/network.json", data: network }],
    links: { version: 1, networks: { example: {} } },
  };
}

test("a conformant site receives a passing report", () => {
  const report = evaluateSiteData(conformantFixture());
  assert.equal(report.score, 100);
  assert.equal(report.status, "conformant");
  assert.ok(report.findings.every((finding) => finding.status === "PASS"));
});

test("reports malformed manifest fields and unresolved front agents", () => {
  const fixture = conformantFixture();
  fixture.manifest.networks[0].front_man = "missing_agent";
  fixture.manifest.networks[0].hocon = "";
  const report = evaluateSiteData(fixture);
  assert.equal(report.findings.find((finding) => finding.id === "manifest_shape").status, "FAIL");
  assert.equal(report.findings.find((finding) => finding.id === "front_agent").status, "FAIL");
});

test("detects duplicate agent names and missing instructions", () => {
  const fixture = conformantFixture();
  fixture.networks[0].data.tools[1].name = "assistant";
  fixture.networks[0].data.tools[1].instructions = "  ";
  const report = evaluateSiteData(fixture);
  assert.equal(report.findings.find((finding) => finding.id === "agents_unique").status, "FAIL");
  assert.equal(report.findings.find((finding) => finding.id === "instructions").status, "FAIL");
});

test("detects credential patterns and credential-bearing fields without exposing values", () => {
  const locations = scanForSecrets({ public: "AKIA1234567890ABCDEF", config: { api_key: "not-for-public-use-1234567890" } });
  assert.equal(locations.length, 2);
  const report = evaluateSiteData({ ...conformantFixture(), links: { version: 1, networks: {}, api_key: "not-for-public-use-1234567890" } });
  const finding = report.findings.find((item) => item.id === "secrets_scan");
  assert.equal(finding.status, "FAIL");
  assert.equal(finding.summary.includes("not-for-public-use"), false);
});

test("siteBaseUrl strips file names, queries, and hashes", () => {
  assert.equal(siteBaseUrl("https://example.test/sub/index.html"), "https://example.test/sub/");
  assert.equal(siteBaseUrl("https://example.test/sub/index.html?mode=test#top"), "https://example.test/sub/");
  assert.equal(siteBaseUrl("https://example.test/sub?mode=test#top"), "https://example.test/sub/");
  assert.equal(siteBaseUrl("https://example.test?mode=test#top"), "https://example.test/");
});

const projectUrl = "https://example.test/agentlens-agentic-web";
for (const [inputUrl, baseUrl, hocon = "./network.json", networkUrl = `${baseUrl}network.json`] of [
  [`${projectUrl}/`, `${projectUrl}/`],
  [projectUrl, `${projectUrl}/`],
  ["https://example.test/", "https://example.test/"],
  [`${projectUrl}/`, `${projectUrl}/`, "/net.json", "https://example.test/net.json"],
  [`${projectUrl}/`, `${projectUrl}/`, "https://cdn.example.test/net.json", "https://cdn.example.test/net.json"],
]) {
  test(`checks ${inputUrl} with network path ${hocon}`, async () => {
    const { manifest, networks, links } = conformantFixture();
    manifest.networks[0].hocon = hocon;
    const resources = new Map([
      [`${baseUrl}agent-manifest.json`, manifest],
      [`${baseUrl}links.json`, links],
      [networkUrl, networks[0].data],
    ]);
    const requested = [];
    const fetchMock = async (url) => {
      requested.push(url);
      if (!resources.has(url)) return { ok: false, status: 404, statusText: "Not Found" };
      return { ok: true, json: async () => resources.get(url) };
    };

    const report = await checkWebsite(inputUrl, fetchMock);
    assert.deepEqual(requested.sort(), [...resources.keys()].sort());
    assert.equal(report.url, baseUrl);
    assert.equal(report.score, 100);
  });
}

test("a browser fetch failure is reported as a readability finding", async () => {
  const requested = [];
  const fetchMock = async (url) => {
    requested.push(url);
    if (url.endsWith("agent-manifest.json")) {
      return { ok: true, json: async () => ({ networks: [{ name: "example", front_man: "assistant", hocon: "./network.json" }] }) };
    }
    if (url.endsWith("network.json")) throw new TypeError("Failed to fetch");
    return { ok: true, json: async () => ({ version: 1, networks: {} }) };
  };
  const report = await checkWebsite("https://example.test/", fetchMock);
  assert.ok(requested.includes("https://example.test/agent-manifest.json"));
  assert.ok(requested.includes("https://example.test/network.json"));
  assert.ok(requested.includes("https://example.test/links.json"));
  assert.equal(report.findings.find((finding) => finding.id === "cors_readability").status, "FAIL");
  assert.equal(report.findings.find((finding) => finding.id === "network_parse").status, "FAIL");
});

test("a readable HTTP error is not mislabeled as a CORS failure", async () => {
  const fetchMock = async (url) => {
    if (url.endsWith("agent-manifest.json")) return { ok: true, json: async () => ({ networks: [] }) };
    return { ok: false, status: 404, statusText: "Not Found" };
  };
  const report = await checkWebsite("https://example.test/", fetchMock);
  assert.equal(report.findings.find((finding) => finding.id === "cors_readability").status, "PASS");
  assert.equal(report.findings.find((finding) => finding.id === "links_json").status, "FAIL");
});

test("non-HTTPS URLs fail the transport check", () => {
  const report = evaluateSiteData({ ...conformantFixture(), url: "http://example.test/" });
  assert.equal(report.findings.find((finding) => finding.id === "https").status, "FAIL");
});

test("invalid input does not produce a false CORS failure", async () => {
  const report = await checkWebsite("not a URL", async () => { throw new Error("fetch should not run"); });
  assert.equal(report.findings.find((finding) => finding.id === "https").status, "FAIL");
  assert.equal(report.findings.find((finding) => finding.id === "cors_readability").status, "PASS");
});

test("the published AgentLens files satisfy the checker", async () => {
  const loadJson = async (path) => JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), "utf8"));
  const manifest = await loadJson("agent-manifest.json");
  const network = await loadJson("agentlens.network.json");
  const links = await loadJson("links.json");
  const report = evaluateSiteData({ url: "https://agentlens.example/", manifest, networks: [{ declared: manifest.networks[0], data: network }], links });
  assert.equal(report.score, 100);
});

test("manifest generation returns linked network and action entries", () => {
  const generated = generateManifest({ brand: "Test site", network_name: "test-net", front_man: "test_assistant" });
  assert.equal(generated.manifest.networks[0].hocon, "./agent-network.json");
  assert.equal(generated.manifest.networks[0].front_man, "test_assistant");
  assert.ok(generated.network.tools.some((tool) => tool.name === "website_check_site" && tool.toolbox === "website_check_site"));
  assert.ok(generated.network.tools.find((tool) => tool.name === "test_assistant").tools.includes("fix_advisor"));
});
