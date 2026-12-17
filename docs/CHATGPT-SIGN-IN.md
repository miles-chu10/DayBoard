# Sign in with ChatGPT

This integration is available in the private, isolated free development preview. Build it with
`DAYBOARD_CHATGPT_PREVIEW=1 DAYBOARD_TEST=1 DAYBOARD_LICENSE=off npm run build` and use a disposable
test profile. Leave commercial inputs unset. Public, paid, demo and Mac App Store builds exclude
the flow.

Onboarding and **Settings → AI** offer **Continue with ChatGPT**. The browser asks which account
to connect and whether DayBoard can use its plan. The first connection with plan usage enabled
shows a confirmation for that account. After connecting, choose ChatGPT as the AI provider and
enable AI separately. DayBoard remembers when you dismiss the confirmation for a saved account
in that profile.

The direct ChatGPT provider uses account-specific models and the public Responses API. It supports briefings, triage, capture, reviews, Assistant conversations, attachments converted to text, and connected MCP tools. MCP tools are available in Assistant conversations only: one-shot runs such as meeting prep and the daily briefing get none on this provider, because those runs may use read-only tools only and this route does not filter them. Google Calendar and Google Tasks data is withheld from this provider, as it is from every provider outside `shared/ai-google-data.ts`. The ChatGPT route sends no reasoning effort, so the composer and Settings show no effort for it. The existing **ChatGPT · Codex** provider remains available separately. The Mac App Store edition does not offer this provider. Dictation still uses the existing OpenAI API-key configuration.

Use **Test ChatGPT** for a small response using the connected plan. The Assistant composer shows
**Using ChatGPT plan** when the chosen route can use the connected plan. **Manage usage** opens
ChatGPT’s usage settings from the account card, the composer, or the Usage settings section. If a
plan limit stops a test request or an Assistant reply, **Manage usage** is the primary action.
Account changes cancel running ChatGPT requests. Sign-out first saves a blocked state so a restart
cannot restore access. DayBoard attempts remote revocation, then clears the encrypted tokens and
keeps the registration for a future sign-in. Settings reports any unconfirmed revocation.

## Storage and protocol

Credentials stay in the main process and are encrypted with macOS Keychain-backed safeStorage in `chatgpt-auth.bin` under the app's user-data directory. They are separate from Google, API-key, and Codex credentials. Status reads do not create a credential file. Demo mode cannot authenticate or send requests.

OAuth uses a per-installation host identity, loopback callback, PKCE, state, nonce, verified OpenID identity and a saved issued client registration. Refreshes are serialized and rotated credentials are saved before further use. Responses use `store:false`, `stream:true`, and require `response.completed`; interrupted, failed or incomplete streams cannot report success. Requests do not automatically retry or change billing providers.

The Glaze and standalone apps keep separate registrations and credentials. The implementation follows the public protocol independently and does not incorporate the noncommercial devkit.

## Validation and release boundary

The automated tests use disposable profiles, synthetic signed ID tokens, intercepted provider
traffic and fake UI account states. A real browser sign-in, actual account eligibility, plan
consumption and persistent real-account restart require manual acceptance. The private preview
does not change public pricing or plan eligibility. See
[OpenAI’s interface guidelines](https://developers.openai.com/siwc/ui-ux-guidelines) for the
requirements that apply before publication.

OpenAI documents this flow for open-source and locally hosted apps. For a paid or remotely hosted app, complete OpenAI's [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/) and confirm the applicable integration access before publication. This source change does not establish that access.

References: [Plan-usage overview](https://developers.openai.com/siwc/token-sharing-open-source), [Sign-in protocol](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [Profiles and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
