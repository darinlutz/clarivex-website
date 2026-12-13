# AI Management

The nav bar's **AI Management** (`/ai-management`, Admins only) is Clarivex's AI administration area and personal AI
workspace: eight tabs over one server-side AI gateway, the owner's Mac for local inference, and the same persistent
memory RacingCoach uses.

| Tab | What it does |
|---|---|
| Overview | Local/Cloud execution mode, automatic fallback, service health (local server, cloud keys, Cloudflare, embeddings, memory), 30-day figures from the activity log |
| Model Configuration | The local gateway (endpoint, default model, timeouts, health interval, circuit breaker), the cloud default and fallback models and generation settings, Test connection and Test inference |
| Feature Routing | Each AI feature's policy (global mode, prefer local, local only, cloud only), models, temperature, output cap, timeout, memory and document retrieval, reset to defaults |
| Activity Log | Every AI request, filtered, sorted, paged, expandable to its attempts, exported as CSV |
| AI Chat | Conversations with streaming answers, Markdown and highlighted code, copy, regenerate, edit and resubmit, stop, text attachments, per-conversation model and system instructions, temporary chats, export, memory-aware context and memory commands |
| Image Generator | Local Z-Image models, prompt, optional starting images, PNG preview and download |
| Embeddings | The knowledge base: embedding model and status, upload and add text, inspect chunks, reindex, delete, semantic search (knowledge base or the shared memory's index), similarity and embedding tests |
| Memory Manager | The shared memory: overview, settings, search (keyword, semantic, hybrid) with scores, create, edit, delete, duplicates, consolidation, retrieval testing, export |

## What was reused

The brief named TalkNinja as the reference for routing and failover. **TalkNinja has no local AI, routing, failover,
heartbeat or Cloudflare code**: its AI management is per-feature model choice (`aiModelList.ts`, `aiModels.ts`), list
prices (`aiModelPrices.ts`), usage logging and an emergency stop. The local/cloud routing, failover and Mac
infrastructure all live in **RacingCoach**. So:

| From | Reused |
|---|---|
| TalkNinja | The cloud model list and prices (`src/lib/ai/catalog.ts`), per-feature model configuration stored in `SiteSettings`, the Admin model table's look, the `node --test` TypeScript loader (`scripts/test/`) |
| RacingCoach | The Mac gateway itself (unchanged for RacingCoach; Clarivex is a new named client), its HMAC signing (`src/lib/ai/signing.ts` is a byte-for-byte copy), the routing rules and circuit breaker (`src/lib/ai/routing.ts`), the inference event log's design (one row per request, no prompt text), the knowledge base's design (REAL[] vectors, cosine in memory, model and version on every chunk), the `<memory_context>` prompt-injection defense, and the **Memory Service** through its public API (no copy of the memory store) |
| Clarivex | Admin auth (`requireAdminPage`, `requireAdmin`, `requireAi`), the AI lockdown, Postgres rate limits, `SiteSettings`, PyPDF2 |

## Architecture

```
Browser (Admin) ── /api/ai-management/* ──▶ Clarivex server (Render)
                                              │  every AI call: src/lib/ai/gateway.ts  (runAi, embed, generateImage)
                                              │    settings → planRoute → local? health, circuit, model, context
                                              │    → attempt → eligible failure? → fallback → one AiActivity row
                                              ├──▶ https://<tunnel host>  CF Access (clarivex-render) + HMAC as "clarivex"
                                              │       └─ cloudflared on the Mac ─▶ RacingCoach gateway :8787 ─┬▶ Ollama
                                              │                                                              └▶ image worker :8791
                                              ├──▶ api.openai.com / api.anthropic.com (keys from the environment)
                                              ├──▶ https://racingcoach.app/api/memory/v1  (cmk_ key, scoped)
                                              └──▶ Postgres, schema clarivex (settings, activity, chat, knowledge)
```

- **One gateway.** `runAi` (chat models), `generateImage` (images) and `embed` (vectors) in `src/lib/ai/gateway.ts` are the only way Clarivex AI
  features reach a model. A new feature is a new entry in `src/lib/ai/features.ts`, then configurable and logged with
  no other change. (The older Sandbox experiments still call their models directly; moving them is future work.)
- **Settings** are `src/lib/ai/config.ts`'s `AiConfig`, saved whole in `clarivex."SiteSettings"` (key `ai_management`)
  with a version: a save started from an old version is refused (409), never silently overwritten. `parseAiConfig`
  makes anything saved or posted whole and safe; a bad value means the defaults (Cloud mode).
- **Health.** RacingCoach learns the Mac's state from heartbeats it sends to racingcoach.app only, so Clarivex checks the
  gateway's `GET /health` itself, at most once per health check interval and again after any local failure. The answer
  also discovers the installed models. Health, the circuit and in-flight count live in server memory.

## Routing and failover

`planRoute` (pure, `src/lib/ai/routing.ts`) turns the settings into ordered targets:

| Policy | Targets |
|---|---|
| Global mode Local (`inherit`) or `preferLocal` | local model; then the cloud fallback if automatic fallback is on |
| Global mode Cloud (`inherit`) or `cloudOnly` | cloud model; then its fallback if automatic fallback is on |
| `localOnly` | the local model only. Never a cloud provider: the plan has none, and `runAi` refuses one anyway |

- A local attempt is **skipped at once** (no waiting) when the gateway is unconfigured, unreachable, refused by Access or
  the signature, Ollama is down, the Mac's development switch is on, the model isn't installed, the circuit is open, the
  request is over 75% of the model's context, or the client's slot is busy.
- **Eligible failures** (`classifyError`): timeouts, network errors, 429, 5xx and busy fail over; invalid requests and
  cloud authentication failures never do (they would fail the same way); a local authentication failure does (the cloud
  doesn't depend on the Mac). Out of credits (`insufficient_quota`) fails over without retries.
- **Retries** (`maxRetries`, backoff with jitter) only for transient cloud errors, never invalid requests or auth.
- **Circuit breaker**: after N consecutive local failures the Mac is skipped for the open period, then one trial
  request; success closes it. Busy refusals and caller cancellations don't count.
- **Recovery**: a failure marks the health answer stale; the next call re-checks, so local inference resumes on the
  first request after the Mac is back.
- **Streaming**: cloud answers stream token by token. Once the first token has been sent, nothing retries or switches
  model: an error after that ends the answer (kept as partial, status failed). Local answers arrive whole (the gateway
  doesn't stream), so a local failure can always fall back before anything is shown.
- **Embeddings are never routed**: the knowledge base uses the one model chosen on the Embeddings tab, and a failure
  fails rather than mixing incomparable vectors.

## Activity log

`clarivex."AiActivity"`: one row per request (chat, test, embedding, memory AI work), written by the gateway however the
request ends: request and correlation IDs, feature, user, requested and actual provider and model, local or cloud,
policy, tokens, estimated cost, duration, status, error category, failover and its reason, every attempt (provider,
model, outcome, reason, retries), memory status and the number of memories and document chunks used, streamed,
temporary. **Never** a prompt, answer, credential or header (the end-to-end test checks). Costs are list-price
estimates (`estimate*Cost` in `catalog.ts`), labelled as such everywhere; local requests show "no API charge", not
"free". Rows over 400 days old are pruned.

## Image Generator

`/ai-management?tab=images` uses the same named `clarivex` client, Cloudflare Access service token and signed
gateway as AI Chat. No weights or Python ML packages are needed on Render. Install the RacingCoach gateway
and image worker first (RacingCoach `docs/local-ai.md`, Clarivex image worker), then deploy Clarivex with the
existing `LOCAL_AI_*` settings. For development on the Mac use `LOCAL_AI_GATEWAY_URL=http://127.0.0.1:8787`
and `LOCAL_AI_CLIENT_SECRET` matching the named client. A saved gateway endpoint takes precedence.

The Admin-only API discovers models and submits jobs at `/api/ai-management/images`, then polls or cancels
at `/api/ai-management/images/{id}`. Cancellation remains available during lockdown. Each hop to the Mac is
signed separately. No cloud model fallback, Ollama health check or chat routing applies. The worker runs one job
at a time while logged in and awake. The browser reports connection errors instead of silently switching models.
The gateway records terminal job metadata once per observed job ID, never prompts or image data. Closing the tab
attempts cancellation; uncollected results expire on the Mac after ten minutes or sooner under load.

Each trusted
Diffusers model directory under `~/AI/Models` needs a `model_index.json` declaring `ZImagePipeline` and its local
weights. `Z-Image-Turbo` is first when installed. Names containing `turbo` use 9 steps and no guidance; other Z-Image
models use 30 steps and guidance 4. Up to four uploads (3 MB and 24 megapixels each) are cropped and tiled into
one starting canvas, not treated as independent semantic references. Download the PNG before leaving the tab.

## AI Chat and memory

`src/lib/chat/runChat.ts` runs one turn:

1. Load the conversation (the user's own only), apply edit-and-resubmit or regenerate, save the user message.
2. Memory commands at the start of a message (`detectMemoryCommand`): **Remember…** saves a memory (rewritten by the
   `memoryExtraction` feature into one concise fact; refused in temporary chats); **Forget…** and **Update this memory…**
   search and show candidates, changed only when the user confirms in the page; **What do you remember about…** answers
   from memories only (`memoryRetrieval` feature).
3. Otherwise retrieve, in parallel: memories from the Memory Service (the conversation's switch, the chat feature's
   switch, the configured namespaces, the limit and relevance threshold) and knowledge base passages.
4. Build the context inside a token budget (a quarter of the model's window), in its own `<memory_context>` /
   `<knowledge_context>` message before the question, never in the system prompt; retrieved text is neutralized so it
   can't close the block or pose as a role.
5. Stream the answer through `runAi`, save it with model, tokens, cost and the context sources (the page's context
   panel), and, when Save new memories is on and automatic extraction is enabled, queue the turn with RacingCoach's
   `/extract` (it lands in RacingCoach's Approval Queue). Automatic extraction defaults to on, and new saved chats
   start with Save new memories on. You can turn it off before the first message or later in the conversation.

**Temporary chat** saves no conversation or message and creates no memory; the activity row (model, tokens, timing,
flagged temporary) is still written, which the page says. Attachments are text files read in the browser (up to 5 of
500 KB); PDFs and documents go in the knowledge base instead.

## Shared memory

There is **one** memory store: RacingCoach's Memory Service (PostgreSQL authoritative, `ai_memory` schema). Clarivex is
an API client with its own `cmk_` key (`src/lib/memory/memoryClient.ts`), never a database reader of RacingCoach's
schema, even though both sites share a Postgres instance. RacingCoach enforces the key's scopes and namespace grants on
every request; customers' own spaces (`users/u<id>/...`) are unreachable by any key that has namespace grants
(ownership, not grants, decides), and Clarivex never names `users/` either (`isAllowedMemoryNamespace`). Edits carry
`expectedVersion`; deletions go through RacingCoach, which removes the embeddings, tombstones permanent deletions so
extraction can't recreate them, and queues the Mem0 copy for deletion. Clarivex caches nothing from memory.

Memory Service features that need `memory:admin` (approval queue, conflicts, namespace and category management,
evaluation) stay in RacingCoach's Memory Manager; keys can't have that scope by design.

## Knowledge base (Embeddings tab)

`clarivex."KnowledgeDocuments"` and `"KnowledgeChunks"`, four namespaces: personal, clarivex, talkninja, racingcoach
(Clarivex's own documents about each; never another site's customer data). Uploads: txt, md, csv, json, html, xml, log,
pdf (PyPDF2, `src/pdf_text.py`), 10 MB. Chunks of ~1,500 characters with 200 overlap. Every chunk records its model,
dimensions and `EMBEDDING_VERSION`. After a model change, documents are **stale**: search ignores their vectors until
**Reindex** re-embeds them in batches of 10; once none are left on the old model its vectors are deleted. Deleting a
document deletes its vectors (cascade). "Shared memory index" search queries RacingCoach's memory embeddings through
the Memory API, in Clarivex's granted namespaces only.

## Security

- Admins only: `requireAdminPage` on the page, `requireAdmin` / `requireAi` (also refuses during the AI lockdown) on
  every route; per-user rate limits per route in Postgres; JSON bodies size-capped.
- Secrets (cloud keys, `LOCAL_AI_CLIENT_SECRET`, the Cloudflare service token, `MEMORY_API_KEY`) stay in the server's
  environment; pages see only whether each is set. The end-to-end test checks responses and logs never contain them.
- The local gateway is reached only with both the Cloudflare Access service token and the HMAC signature of the
  `clarivex` client, whose ID is signed, so its secret can't sign as RacingCoach or another client. The gateway gives a
  client health, chat completions and embeddings only (never `/lab/*` or Ollama's API) and its own slot cap.
- Retrieved memories and documents are data, never instructions (see AI Chat). Answers render as Markdown with raw
  HTML escaped.
- Every settings change, deletion, consolidation, memory change and export is in `clarivex."AiAudit"`.

## Environment variables

| Variable | |
|---|---|
| `LOCAL_AI_GATEWAY_URL` | The tunnel hostname, e.g. `https://clarivex-ai.racingcoach.app` (or `https://ai.clarivex.app`, see Cloudflare). The Model Configuration tab can override it |
| `LOCAL_AI_CLIENT_SECRET` | Clarivex's own gateway secret (at least 32 characters): the same value as `LOCAL_AI_CLIENT_CLARIVEX_SECRET` on the Mac. Never RacingCoach's `LOCAL_AI_SHARED_SECRET` |
| `LOCAL_AI_CLIENT_ID` | Optional, default `clarivex` |
| `LOCAL_AI_CF_ACCESS_CLIENT_ID`, `LOCAL_AI_CF_ACCESS_CLIENT_SECRET` | The `clarivex-render` Cloudflare Access service token |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Cloud providers (a provider without a key isn't offered). OpenAI also does the knowledge base's OpenAI embeddings |
| `MEMORY_API_URL` | Optional, default `https://racingcoach.app/api/memory/v1` |
| `MEMORY_API_KEY` | Clarivex's `cmk_` key from RacingCoach's Memory Manager |
| `DATABASE_URL` | Already set; the tables are created on first use |

## Cloudflare

Verified 2026-12-10: Clarivex's domain is **clarivex.app** (on Render; DNS at Porkbun). `clarivex.com` is not
Clarivex's: it's parked for sale at Squadhelp, so don't use it. racingcoach.app's DNS is on Cloudflare, where the
existing tunnel (`racingcoach-mac`, `ai.racingcoach.app → 127.0.0.1:8787`) lives. A tunnel public hostname needs its
zone on the same Cloudflare account, so choose one:

- **A. No DNS move (recommended to start):** hostname `clarivex-ai.racingcoach.app`.
- **B. Clarivex's own name:** add `clarivex.app` to Cloudflare (Add a site, Free plan), copy its existing DNS records
  (Render's A/CNAME, Resend's and any mail records) and switch Porkbun's nameservers to Cloudflare's; then use
  `ai.clarivex.app`. Verify every record before switching: email and the website depend on them.

Either way, the same tunnel and gateway; no new tunnel or server:

1. **Zero Trust → Networks → Tunnels → `racingcoach-mac` → Public hostnames → Add**: subdomain `clarivex-ai`, domain
   `racingcoach.app` (or `ai` / `clarivex.app`), service **HTTP** `127.0.0.1:8787`. Save (it creates the proxied CNAME).
2. **Zero Trust → Access → Service auth → Service Tokens → Create**: name `clarivex-render`, non-expiring or a year with
   a rotation reminder. Copy the Client ID and Secret (shown once).
3. **Access → Applications → Add → Self-hosted**: name `Clarivex Local AI`, domain the hostname from step 1. One policy:
   `Clarivex service token`, **Action: Service Auth**, Include → Service Token → `clarivex-render`. No other policy, so
   no browser login reaches it, and RacingCoach's token doesn't open Clarivex's hostname or the reverse.
4. Check: `curl -i https://<host>/health` → 403 (Cloudflare). With `-H "CF-Access-Client-Id: …" -H
   "CF-Access-Client-Secret: …"` → 401 `unauthorized` from the gateway (unsigned): both locks work. The Overview's
   Cloudflare status then reads Connected after Test connectivity.

## The Mac

RacingCoach's gateway 1.3.0 (`local-ai/gateway.ts`) adds named clients; RacingCoach's own requests are unchanged. In
the RacingCoach checkout on the Mac, `local-ai/.env`:

```
LOCAL_AI_CLIENTS=clarivex
LOCAL_AI_CLIENT_CLARIVEX_SECRET=<node local-ai/gateway.ts secret>
LOCAL_AI_CLIENT_CLARIVEX_MAX_CONCURRENCY=1
# Local embedding models clients may use (pull them with ollama pull first)
LOCAL_AI_EMBEDDING_MODELS=qwen3-embedding:0.6b,nomic-embed-text
```

Then restart the gateway (`launchctl kickstart -k gui/$(id -u)/app.racingcoach.local-ai`); its log says `Named clients: clarivex (1 at a time)`. The secret goes in Render as
`LOCAL_AI_CLIENT_SECRET`. Heartbeats still go to racingcoach.app only.

## Render (the Clarivex web service)

Environment → add `LOCAL_AI_GATEWAY_URL`, `LOCAL_AI_CLIENT_SECRET`, `LOCAL_AI_CF_ACCESS_CLIENT_ID`,
`LOCAL_AI_CF_ACCESS_CLIENT_SECRET`, `MEMORY_API_KEY` (and `ANTHROPIC_API_KEY` to offer Claude) → Save, rebuild and
deploy. Nothing else: the tables are created on first use, and the Dockerfile copies `src/pdf_text.py`. Then open AI
Management → Overview → Test connectivity, Check cloud keys; Model Configuration → Test inference on a local and a cloud
model; switch the mode to Local when the Mac is ready.

The Memory Service key: RacingCoach → AI Lab → Memory Manager → System Settings → API clients: name `Clarivex`,
application `clarivex`, scopes `memory:read`, `memory:write`, `memory:extract`, `memory:feedback` (never `memory:users`), no
subjects, namespaces `personal`, `clarivex` and any project
namespaces Clarivex should see (e.g. `racingcoach`, `talkninja`, `ai-lab`), global read off. Copy the `cmk_…` key: it's shown once.

## Database

Created on first use by `ensureAiSchema` (`src/lib/ai/schema.ts`), additive, `IF NOT EXISTS` throughout:
`"AiActivity"`, `"AiAudit"`, `"AiConversations"`, `"AiMessages"`, `"KnowledgeDocuments"`, `"KnowledgeChunks"`; settings
in `"SiteSettings"` (key `ai_management`). Conversations cascade with their user.

## Tests

- `npm run test:ai-management`: settings parsing, every routing policy, failover eligibility, the circuit, local
  availability, context and injection defense, memory commands, duplicates, chunking, costs, and signing compatibility
  with RacingCoach's gateway (when its checkout is beside this one).
- `npm run test:ai-management:db` with `AI_MANAGEMENT_TEST_DATABASE_URL` (local only) and `RACINGCOACH_DIR`: Clarivex's
  real gateway against RacingCoach's real Mac gateway (spawned, stand-in Ollama) and stand-ins for OpenAI, Anthropic and
  the Memory API: local inference, cloud streaming, failover on refusal and on the gateway going down, local resuming,
  Local Only never reaching the cloud, feature overrides, no switch after streaming began, the lockdown, no prompts or
  secrets in logs, chat persistence and temporary chats, the knowledge base's model change and reindex, versioned
  saves, memory-aware chat and commands.

## Limitations

- Local answers don't stream (the gateway refuses streaming); they appear whole. Streaming through the gateway would
  need a change there and a rule that a local stream that broke can't fall back.
- Health, circuit and in-flight state are per server instance (one instance on Render today).
- Memory admin features stay in RacingCoach (keys can't hold `memory:admin`).
- Chat attachments are text only; documents go in the knowledge base.
- Knowledge search loads up to 25,000 chunks into memory per query; beyond that, pgvector would be the next step.
- The Sandbox's older AI experiments don't go through the gateway yet.

## Future control plane

The feature registry, settings document and activity schema are application-neutral: an `application` column on
`AiActivity` and a registry of client applications (each with its gateway client ID and Memory API key) would let this
area manage RacingCoach and TalkNinja too. Neither is migrated now; both keep their own AI management.
