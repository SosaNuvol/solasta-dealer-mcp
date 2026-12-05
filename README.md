# solasta-dealer-mcp

A public [MCP](https://modelcontextprotocol.io) server that lets homeowners and businesses use an AI assistant (Claude, ChatGPT, Gemini and others) to get a price range for permanent roofline lighting, map their roofline as a KML or price it from their architectural drawings, and ask a Solasta dealer for a quote.

It runs on Cloudflare Workers at `mcp.mysolasta.com` and holds no business rules: prices, KML reading and lead creation all happen in the Solasta API (`api/public/...`), with the same code staff use.

| Endpoint | For |
| --- | --- |
| `https://mcp.mysolasta.com/mcp` | Any address: tools find the dealer from the ZIP code. |
| `https://mcp.mysolasta.com/d/{dealer}/mcp` | One dealer (`/d/solasta/mcp`); tools take no dealer argument. A dealer's website links to its own. |
| `https://mcp.mysolasta.com/drawing` (and `/d/{dealer}/drawing`) | Web page where a person uploads a drawing set and sees the estimate; `drawing_upload_link` gives it to the assistant. |

Transport: Streamable HTTP, stateless, JSON responses. No sign-in for AI clients.

## ChatGPT plugin

`plugins/openai/` is the package for OpenAI's plugin directory (platform.openai.com/plugins): `plugin.json` (listing, review test cases), `mcp.json` (this server), an onboarding skill and the logo. Build the upload with `cd plugins/openai && zip -r ../../dist/solasta-openai-plugin.zip plugin.json mcp.json skills assets`, and raise `version` in `plugin.json` on every resubmission.

OpenAI verifies the domain by fetching `https://mcp.mysolasta.com/.well-known/openai-apps-challenge`. Copy the token from the portal's **MCPs → Connect** drawer and set it as a Worker variable, then deploy: `npx wrangler secret put OPENAI_APPS_CHALLENGE`. The route answers 404 until it is set.

## Claude plugin

`plugins/solasta/` is a Claude plugin that bundles this server with guided skills (estimate from an address, map a roofline KML, price drawings, request a quote). This repository is its marketplace (`.claude-plugin/marketplace.json`):

```
/plugin marketplace add SosaNuvol/solasta-dealer-mcp
/plugin install solasta@solasta-lighting
```

On claude.ai and in Cowork: Customize > Plugins > Add > Add marketplace, `SosaNuvol/solasta-dealer-mcp`. See `plugins/solasta/README.md`. Check changes with `claude plugin validate .` and `claude plugin validate ./plugins/solasta`, and raise the plugin's `version` in `plugin.json` on every release.

## Tools

| Tool | Does | API route |
| --- | --- | --- |
| `find_dealer` | Dealers that serve a ZIP code | `GET api/public/dealers?zip=` |
| `get_dealer_info` | Contact details, service area, how estimates work | `GET api/public/{dealer}/profile` |
| `list_products` | Rails (per foot) with colors, add-ons, camera system parts, new-construction pre-wire, fixed costs, public promotions | `GET api/public/{dealer}/catalog` |
| `estimate_from_address` | Rough range: address → US Census geocoder → OpenStreetMap building outline → perimeter feet | `POST api/public/{dealer}/estimates` (`source: Footprint`) |
| `kml_instructions` | Google Earth steps and pin naming rules (also resource `solasta://guides/roofline-kml`) | none |
| `check_kml` | Reads a KML like the installer's tools; feet by side and problems to fix | `POST api/public/{dealer}/kml-checks` |
| `estimate_from_kml` | Tighter range from the person's KML | `POST api/public/{dealer}/estimates` (`source: Kml`) |
| `estimate_from_drawing` | Range from the roof plan of an architectural drawing set (vector PDF): outer and raised roof edges at the printed scale | `POST api/public/{dealer}/drawing-estimates` (multipart) |
| `drawing_upload_link` | Link to the upload page, for assistants that can't pass a file | none |
| `get_estimate` | An estimate by id (the upload page's result, pasted back into the chat) | `GET api/public/{dealer}/estimates/{id}` |
| `request_quote` | Sends the person's details (and KML) to the dealer as a lead; a KML or drawing estimate's id attaches its file; optional `newConstruction` (builder, subdivision, lot, framing and completion dates) for a home being built | `POST api/public/{dealer}/quote-requests` |

The estimate tools take `addOns` from `list_products`: add-ons, camera parts and pre-wire (the API prices each in its own section; a per-foot pre-wire takes the roofline's feet and makes the estimate two-phase). `estimate_from_drawing` sends them as the form's `addOns` text (`SKU:quantity`, comma-separated).

Prompt: `plan_my_lights`.

Every price is a range (the dealer's uncertainty: ±25% from a footprint, ±10% from a KML by default, rounded to $50) and says it is at retail prices, that seasonal promotions, discounts and installation details change the final price, and that the dealer confirms the price after checking the roofline. The API's closing note also points to the dealer's affiliate program when the dealer has one. When the dealer has a quote form (`PublicEstimates:QuoteFormUrls` in the API), each estimate ends with a link to it that carries the estimate id and the address the person gave (`street`, `city`, `state`, `zip`), so the form opens filled in and the person can ask for a quote there instead of through `request_quote`. An address no dealer serves gets "not in your area yet"; its quote request is kept for `DEFAULT_DEALER`, marked out of area.

## Architectural drawings

AI apps differ in how a file can reach a remote MCP server, so a drawing set gets to the API three ways (`src/drawing.ts`, `src/uploadPage.ts`):

1. **A link** (`drawingUrl`): the Worker downloads the PDF from a public https link. Google Drive (`/file/d/{id}/view`) and Dropbox share links are turned into download links. Links with credentials, IP addresses or local names are refused.
2. **ChatGPT attachments** (`drawing`): the tool declares `_meta["openai/fileParams"] = ["drawing"]`, so ChatGPT passes `{ download_url, file_id }` for a PDF the person attached, and the Worker downloads it like a link.
3. **The upload page** (`/drawing`): for Claude, Gemini, Copilot and others that can't pass a file. The person picks the PDF and the ZIP; the page prices it and shows the estimate id with a Copy button ("My Solasta drawing estimate is MAPE... (dealer solasta)"), which the assistant reads with `get_estimate`.

The API (`RoofPlanReader`) finds the page titled ROOF PLAN, reads its printed scale, measures the outer roof edge and the raised roof edges, and prices the feet with the dealer's KML uncertainty (±10% by default). Only vector PDFs work; a scan or a photo has no lines to measure. The API keeps the PDF, and `request_quote` with that estimate id attaches it to the lead as a draft drawing measurement. Every file is checked to start with `%PDF-` and is at most 45 MB.

## Abuse limits

- `REQUEST_LIMITER`: 60 MCP requests (and upload page visits) a minute per IP. `QUOTE_LIMITER`: 3 quote requests a minute per IP. `DRAWING_LIMITER`: 5 drawings a minute per IP, from the tool and the upload page together (Cloudflare rate limiting bindings).
- MCP request bodies over 1 MB, KML text over 500,000 characters and drawings over 45 MB are refused.
- `request_quote` refuses throwaway email domains and fake phone numbers (`src/contact.ts`). There is no captcha because an AI assistant can't solve one; every lead is tagged with source "AI Assistant" so staff can tell them apart. A per-dealer email confirmation step can be added if spam shows up.

## Setup

```bash
npm install
npm test            # vitest, no network
npm run typecheck
npx wrangler dev    # local; set MCP_CLIENT_SECRET in .dev.vars to reach a real API
```

Configuration (`wrangler.jsonc`):

| Name | Kind | Value |
| --- | --- | --- |
| `SOLASTA_API_URL` | var | `https://api.mysolasta.com` |
| `IDENTITY_TOKEN_URL` | var | NOAH Identity Server token endpoint |
| `MCP_CLIENT_ID` | var | `dealer-mcp` |
| `MCP_CLIENT_SECRET` | secret | `npx wrangler secret put MCP_CLIENT_SECRET` |
| `DEFAULT_DEALER` | var | `solasta` |

The Identity Server needs a `dealer-mcp` client (client credentials, scope `public.estimate`, no `sub`/`tenant_id` claims). The API signs each `{dealer}` request in as that dealer's service user from `ACC.DealerPublicProfiles`.

## Deploy

`npx wrangler deploy` publishes to the `mcp.mysolasta.com` custom domain (the `mysolasta.com` zone must be in the same Cloudflare account). Check it with the [MCP Inspector](https://github.com/modelcontextprotocol/inspector) against `https://mcp.mysolasta.com/mcp`.

## Troubleshooting

Run `npx wrangler tail` (or open the Worker's Logs in the Cloudflare dashboard) and retry the tool. Each failure logs one line:

| Log line | Meaning |
| --- | --- |
| `Identity Server unreachable` / `refused the dealer-mcp client` / `answered without a token` | The `dealer-mcp` client or its secret is wrong or missing on the Identity Server, or it is down |
| `Solasta API unreachable` / `Solasta API call failed` | The API is down or answered with an error (the status is logged) |
| `Address lookup ...` | The US Census geocoder is down |
| `Building outline lookup ...` | A map service refused or timed out; the next Overpass server in `OVERPASS_URLS` is tried, then the OpenStreetMap API |
| `Drawing download failed` | A drawing link could not be fetched (the host is logged, not the link) |
| `Drawing upload failed` | The upload page hit an unexpected error |
| `Tool failed` | Anything else, with the error's name and message |
| `Illegal invocation` | `fetch` was called as a method of another object; the Workers runtime only allows a plain call |

## Directory listings

`initialize` returns the server's `websiteUrl` (`https://mysolasta.com`) and an `icons` entry with the Solasta logo from the website (`ICON_URL` in `src/server.ts`). Its file name carries the website's build hash, so update `ICON_URL` and `server.json` together if the logo URL changes. Every tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint`, as the ChatGPT directory requires; a test checks it.

`server.json` describes the server for the [official MCP Registry](https://registry.modelcontextprotocol.io) as `com.mysolasta/lighting`, a remote `streamable-http` server at `https://mcp.mysolasta.com/mcp`. Keep its `version` equal to `SERVER_VERSION` and `package.json` (a test checks it). Publishing needs Andres's OK; it uses DNS auth for `mysolasta.com`:

```sh
mcp-publisher login dns --domain mysolasta.com --private-key <key>   # after adding the TXT record the tool prints
mcp-publisher publish
```

## Try it in Claude

Settings → Connectors → Add custom connector → `https://mcp.mysolasta.com/mcp`.
