# Sign in with ChatGPT

Settings → AI includes a ChatGPT account card with a **Continue with ChatGPT** button. The browser asks which ChatGPT account to connect and whether DayBoard can use its plan. After connecting, choose ChatGPT as the AI provider and enable AI. Signing in does not change those choices automatically.

The direct ChatGPT provider uses account-specific models and the public Responses API. It supports briefings, triage, capture, reviews, Assistant conversations, attachments converted to text, and connected MCP tools. MCP tools are available in Assistant conversations only: one-shot runs such as meeting prep and the daily briefing get none on this provider, because those runs may use read-only tools only and this route does not filter them. Google Calendar and Google Tasks data is withheld from this provider, as it is from every provider outside `shared/ai-google-data.ts`. The ChatGPT route sends no reasoning effort, so the composer and Settings show no effort for it. The existing **ChatGPT · Codex** provider remains available separately. The Mac App Store edition does not offer this provider. Dictation still uses the existing OpenAI API-key configuration.

Use **Test ChatGPT** for a small response using the connected plan. **Manage usage** opens ChatGPT's usage settings. Account changes cancel running ChatGPT requests. Sign-out removes local credentials while retaining the issued registration for a future sign-in; a failed remote revocation is shown in Settings.

## Storage and protocol

Credentials stay in the main process and are encrypted with macOS Keychain-backed safeStorage in `chatgpt-auth.bin` under the app's user-data directory. They are separate from Google, API-key, and Codex credentials. Status reads do not create a credential file. Demo mode cannot authenticate or send requests.

OAuth uses a per-installation host identity, loopback callback, PKCE, state, nonce, verified OpenID identity and a saved issued client registration. Refreshes are serialized and rotated credentials are saved before further use. Responses use `store:false`, `stream:true`, and require `response.completed`; interrupted, failed or incomplete streams cannot report success. Requests do not automatically retry or change billing providers.

The Glaze and standalone apps keep separate registrations and credentials. The implementation follows the public protocol independently and does not incorporate the noncommercial devkit.

## Validation and release boundary

This code was written on 2026-10-09 against `b381694` and ported onto main in December 2026. The port ran the offline checks only (format, typecheck, lint, unit tests). `e2e/chatgpt.spec.ts`, the macOS build and packaging were not run after the port.

The automated tests use disposable profiles, synthetic signed ID tokens, intercepted provider traffic and fake UI account states. A real browser sign-in, actual account eligibility, plan consumption and persistent real-account restart still require manual acceptance. OpenAI's interface guidelines also ask for a first-sign-in notice, a "Using ChatGPT plan" label with a usage link near the composer, a usage-limit state, and a pricing page that says which plans support ChatGPT plan usage. Settings has the label and the **Manage usage** button; the rest is not built.

OpenAI documents this flow for open-source and locally hosted apps. For a paid or remotely hosted app, complete OpenAI's [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/) and confirm the applicable integration access before publication. This source change does not establish that access.

References: [Plan-usage overview](https://developers.openai.com/siwc/token-sharing-open-source), [Sign-in protocol](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [Profiles and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
