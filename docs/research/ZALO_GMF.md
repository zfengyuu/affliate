# Zalo OA Group Message Feature (GMF) feasibility

**Checked:** 2026-11-18 (Asia/Ho_Chi_Minh)

**Decision gate:** **NEEDS ACCESS** before building or enabling a live adapter. Zalo publishes OA GMF API and webhook documentation, but live eligibility depends on an OA's service plan, an OA-authorized app with group permissions, and webhook setup. None of those account-specific conditions were tested here.

## Scope and evidence rules

This review uses public Zalo-owned developer and OA documentation only. No Zalo account was signed into, no credentials were used, and no provider API or webhook was called. “Published” below means the official documentation states it; “Unknown” means the consulted material does not establish it. No claim here implies that this project's app or a particular OA has access.

The current public docs establish a supported OA-to-GMF route. They do not establish an API for arbitrary personal Zalo groups. Treat personal-group support as **unsupported/unverified** for this product until Zalo documents it; do not reuse personal-session automation or reverse engineer private interfaces.

## Eligibility and operating model

- **Account and plan:** GMF is for business Official Accounts using an OA service package. The OA guide lists GMF-10, GMF-50, GMF-100, and GMF-1000 group tiers. The separate API schema example lists `gmf10`, `gmf50`, and `gmf100` but omits `gmf1000`; confirm currently purchasable limits with the OA's plan before productizing any limit.
- **OpenAPI access:** OA OpenAPI requires a Zalo App authorized by an OA administrator. Zalo's public overview describes OpenAPI as a paid OA feature. The GMF text-send endpoint explicitly requires the app permission “manage group information.” Having a Zalo personal account or an OA alone is not sufficient evidence that a given app can call it.
- **Purchasing/renewing groups:** The OA help guide says additional GMF groups require linking the OA to a ZBS account, and purchase actions require appropriate OA and ZBS administrator/editor roles. Group service can expire; the guide says an expired group is dissolved after 45 days if not renewed.
- **Group ownership and member policy:** GMF groups are created and managed by a business OA for its audience; Zalo's guide says the OA is the group leader and cannot leave. Member messaging, join approval, link-based joins, and history visibility are configurable. Link-based join requests can require leader/deputy approval; OA Manager invitations are limited to users following the OA.
- **Personal Zalo groups:** The reviewed GMF API docs address OA-created/managed groups and use OA group IDs. They do not document listing, joining, reading, or sending to arbitrary groups created under personal accounts. This is an evidence gap, not a claim that no such capability exists anywhere in Zalo.

## Official integration surface

### Authentication

The Zalo Platform Document Hub describes an OAuth 2.0 OA flow: a Zalo App and OA administrator consent are involved; the example uses an authorization code and `code_verifier`/PKCE, exchanges the code at `https://oauth.zaloapp.com/v4/oa/access_token`, and sends the resulting OA access token in the `access_token` header for OA APIs. The example keeps the app `secret_key` on the server side. This is an OA authorization flow, not a personal-account cookie or personal Zalo session.

**Unknown:** Required OA permission combinations and approval status for our app, token lifetime/refresh handling for this project's storage, and whether webhook delivery can be enabled for our app/OA are account-specific and were not checked.

### Send and read

- Official text-send endpoint: `POST https://openapi.zalo.me/v3.0/oa/group/message`, JSON `recipient.group_id` plus `message.text`, with the OA access-token header. The documented success response includes `message_id` and `group_id`. The endpoint requires the app to be granted group-information management permission.
- Official recent-chat endpoint: `GET https://openapi.zalo.me/v3.0/oa/group/listrecentchat` with `offset` and `count`; the example returns `group_id`, sender fields, message ID/type/time, and content. The page also requires group-information management permission.
- **Unknown:** The consulted current pages did not establish a complete, paginated inventory API for every GMF group. `listrecentchat` is documented as recent messages and must not be treated as an authoritative group catalogue without confirming its coverage. Group listing, membership enumeration and history depth need verification in an authorized OA/API Explorer session.

### Webhook and event mapping

Zalo's OA integration guide describes application webhooks as HTTP `POST` requests with JSON. The GMF webhook documentation names user and OA message events such as `user_send_group_text` and `oa_send_group_text`, and analogous image/link/audio/video/file/sticker/GIF/location/business-card variants. The sample includes `app_id`, `oa_id`, `sender.id`, `recipient.id` (group ID), `event_name`, `message`, and a millisecond timestamp. Text payload examples use `message.msg_id`; the field description elsewhere says `message_id`, so the identifier spelling must be checked against a real, authorized sample before finalizing a production parser.

| Zalo GMF webhook field/event | Proposed provider-neutral mapping | Evidence / handling |
| --- | --- | --- |
| `recipient.id` | `payload.group_id`; stable `thread_id` derived from normalized group ID using P04-T01 identity helpers | Group ID is documented; no provider thread ID is shown. |
| `sender.id` | `payload.sender_id`; `sender_name` only if a documented event provides it | ID is in the webhook sample. Display name availability is not established by this webhook page. |
| `message.msg_id` / `message.message_id` | external message/event identity input to P04-T01 stable event ID helper | **Unknown/conflicting field spelling** in the docs; do not synthesize an ID if absent. |
| `timestamp` | parse millisecond timestamp to `occurred_at` UTC | Field and unit are documented; invalid/unparseable values should be rejected/quarantined. |
| `user_send_group_*` | candidate `MESSAGE_RECEIVED`; `is_from_self=false` | Only treat the known user-origin event family as inbound. Unknown event names remain unhandled. |
| `oa_send_group_*` | OA-origin echo; `is_from_self=true` if represented | The current event union has no outbound-echo event. Do not feed an OA echo back into an inbound automation route; record/ignore until the contract defines echo handling. |
| `message.text` | normalized `text` for text events | Basic text mapping is documented. |
| `attachments`, `quote_msg_id`, mentions | **Unknown / not representable in current message contract** | GMF docs describe attachment types and quote/mention markers, while P04-T01's normalized message has no attachment or reply fields. Preserve/quarantine or extend contracts before claiming full-fidelity media/reply support. |
| `app_id` and `oa_id` | resolve to the already-authorized configured account; do not trust an event to create an account binding | IDs appear in examples; binding policy is our design requirement, not an API guarantee. |

### Webhook signature: mock-only test

The official GMF webhook page documents `X-ZEvent-Signature` as `mac = sha256(appId + data + timeStamp + OAsecretKey)` and describes `data` as the returned JSON string. A tiny helper and synthetic unit test under `sidecar/src/adapters/zalo-gmf/` exercise that documented concatenation with a dummy secret. The test makes no network request and contains no real identifiers or credentials.

**Not production-ready:** the consulted page does not fully specify the wire encoding/header parsing, whether `timeStamp` is the payload field or another value, raw-body/canonical JSON requirements, freshness window, or replay behavior. The helper therefore verifies only a caller-supplied hexadecimal digest against the published formula. Confirm those details from current docs or Zalo support before accepting live webhooks; add replay protection and raw-body handling only after the provider contract is confirmed.

## Decision gate

**NEEDS ACCESS.** Keep any live connector disabled until an authorized test environment provides all of the following:

1. A business OA with a current service plan and GMF enabled, including an available test GMF group.
2. A Zalo App authorized by that OA for group-information management and the needed webhook events.
3. A configured, reachable webhook URL and non-production credentials supplied through the approved secret store.
4. A provider-confirmed webhook signature format/canonicalization, and verified behavior for group inventory, supported member limits and message ID fields.

If the OA/app cannot be granted those permissions, mark the live adapter **NO-GO**; retain the documentation and offline signature test only. This task did not implement calls to Zalo or a full `ChannelAdapter`.

## Official source register

All sources below are Zalo-owned OA / developer documentation. Links were publicly accessible without sign-in on the checked date; no account credentials were used.

| Source | Claims used | Access note |
| --- | --- | --- |
| [Zalo Platform Document Hub — OA Open APIs](https://docs.zaloplatforms.com/docs/OA) | OAuth 2.0, OA authorization-code example, PKCE `code_verifier`, token exchange endpoint/header | Readable public page, accessed 2026-11-18. |
| [Zalo Platform Document Hub — OA integration overview](https://docs.zaloplatforms.com/docs/OA/bat-dau/kham-pha) | OA/App model; app authorization; webhook POST model | Readable public page, accessed 2026-11-18. |
| [Zalo Official Account — OA OpenAPI overview and extensions](https://oa.zalo.me/home/resources/library/tinh-nang-mo-rong-nang-cap-zalo-oa_2410156908111809541) | OA OpenAPI is described as a paid OA feature | Readable public page, accessed 2026-11-18. |
| [Zalo Platform Document Hub — GMF text message](https://docs.zaloplatforms.com/docs/OA/nhom-chat-gmf/tin-nhan/text_message) | Exact documented text send endpoint, request/response fields, group permission | Readable public page, accessed 2026-11-18. |
| [Zalo Official Account — GMF group management](https://oa.zalo.me/home/documents/vie/guides/quan-ly-nhom-gmf_1954166378348758227) | OA ownership, group tiers, member controls, ZBS linkage/roles, expiration | Readable public page, accessed 2026-11-18. |
| [Zalo Developers — GMF message webhook](https://stc-developers.zdn.vn/docs/v2/official-account/webhook/nhom-chat-gmf/message_webhook) | Event names/fields, signature formula, attachments, quote/mention notes | Official legacy developer-doc host. Search index exposed the page text; direct page extraction rendered only the shell on this run. Treat exact signature-wire details as needing confirmation. Accessed 2026-11-18. |
| [Zalo Developers — recent GMF chats](https://stc-developers.zdn.vn/docs/v2/official-account/nhom-chat-gmf/quan-ly/list_recent_chat) | Recent-chat route, pagination, group/message fields and group permission | Official legacy developer-doc host. Search index exposed the page text; direct page extraction rendered only the shell on this run. Accessed 2026-11-18. |
| [Zalo Developers — update GMF asset](https://stc-developers.zdn.vn/docs/v2/official-account/nhom-chat-gmf/quan-ly/update_asset) | Group status/metadata and the API example's asset tier values | Official legacy developer-doc host; public indexed text accessed 2026-11-18. Its tier list differs from the OA guide, so current availability is **Unknown**. |
