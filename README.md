# AgentLens — Open Agentic Web Inspector

AgentLens is a static, no-build-step website that inspects public agentic website files and helps visitors understand the results. It checks HTTPS, manifest and network JSON, browser readability (including likely CORS issues), agent names and entry points, instructions, tool references, grounded capability, peer policy, BYOK router declarations, `sly_data` rules, obvious embedded credentials, and `links.json`.

## Run locally

Use a local HTTP server so browser modules and JSON files load correctly:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>. There is no bundler or install step. Run the pure checker tests with:

```sh
node --test
```

The `checker.js` module contains the browser-independent inspection logic and can also be imported by Node. `site-actions.js` exposes the local `window.AgentLensActions` methods used by the interface and model tool loop.

## Check a website

Paste an HTTP or HTTPS URL. AgentLens requests `/agent-manifest.json`, each declared network's `hocon` target, and `/links.json` with browser `fetch`. Sites must permit browser reads of those files; a failed fetch is reported as an unreadable/CORS finding because browsers intentionally hide the exact cause. The report gives a 0–100 score, per-check status, plain-language advice, and copyable fix snippets. Recent reports are kept in browser `localStorage`; use **Export Markdown** for a portable report.

The manifest generator downloads a linked `agent-manifest.json` and `agent-network.json` starter pair. Review and edit the files for your own tools, policy, host, and deployment before publishing.

## BYOK chat and privacy

Chat is optional and disabled until a visitor configures a provider and key in **AI model settings**. Provider presets are Otari, OpenAI, and OpenRouter; a compatible custom base URL and model are also supported. The key is stored in that browser's `localStorage` until deleted and is sent only in the `Authorization: Bearer …` header to the chosen router. It is not included in reports or trace entries. Configure a router that permits requests from the site's origin; browser CORS policy can prevent a direct request. Never paste a key into the chat transcript.

Website checking and peer discovery do not use the model key. Peer discovery shows the origin in a consent dialog before requesting its public `agent-manifest.json`; it only displays declared network and front-agent names.

## Conformance files

- `agent-manifest.json` advertises the AgentLens network, front agent, router/BYOK endpoint, peer policy, action module, theme, and static deployment.
- `agentlens.network.json` describes the assistant, repair advisor, local tool names, model hint, step limit, and sensitive-data rules.
- `links.json` advertises the `agentlens` network.
- `site-actions.js` provides `check_site`, `get_last_report`, `explain_check`, and `generate_manifest` as JSON-compatible local actions.

## License

MIT. See [LICENSE](LICENSE).
