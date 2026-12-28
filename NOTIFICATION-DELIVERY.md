# Notification reliability update

Registering a device now replaces only that endpoint. Other devices belonging to the same member remain registered. Hub status checks require the chosen name and this device's endpoint to match.

The send API returns HTTP 502 if no device matches, any requested member has no provider acceptance, or a matched device fails. HTTP 200 means all tracked devices were accepted by their push providers, not that an alert reached a person. Existing callers can continue using `sent`; it now counts provider acceptances. `accepted`, `failed`, `missingRecipients`, `status`, and `deliveryId` provide more detail.

Callers should provide a stable `notificationId` for retries. The Hub stores per-device results on the persistent disk and skips devices already accepted for that ID. Temporary failures respect Retry-After (minimum one minute); the caller must retry. The automatic training cron supplies retries every five minutes while the reminder is due. Permanent 404/410 endpoints are removed. The Hub does not resend accepted messages merely because a phone acknowledgement is absent. If a provider accepts a request but its response is lost, retrying may still produce a duplicate; distributed push cannot guarantee exactly-once delivery.

Messages default to one hour TTL with high urgency; callers can set `ttlSeconds` up to 24 hours. Training reminders set TTL to the signup cutoff. Expired messages are not retried under the same ID. Reusing an ID with different message content returns 409.

Visit `/notification-status.html` and sign in with the existing Hub admin password. Recent notifications show provider acceptance, phone receipt, display request, and click separately. Missing acknowledgement means unconfirmed, not proven failure. Focus settings and other OS behavior may still suppress an audible/visible alert. Confirmation timestamps reflect when the Hub received the acknowledgement, which can be delayed while offline.

Phone acknowledgements use per-device random tokens included in the encrypted push payload. They are queued locally if the Hub cannot be reached, then retried on a later push, worker activation, or Hub visit. The admin API omits these tokens and endpoint hashes. Phone clicks support both old and new notification formats.

History is stored separately from the roster in `.hub-deliveries.json` beside `HUB_STATE_FILE`, and retained for 30 days; the page shows the latest 200 records. Express does not serve dotfiles. Keep the existing Render disk and VAPID/environment settings. This implementation expects the existing single Node service on one persistent disk; do not horizontally scale it without a transactional shared database.

## Rollout

1. Deploy this Hub update first, preserving the current persistent disk and environment. Do not replace live data files with files from a source archive.
2. Deploy the companion Training Signup patch. It checks detailed Hub results, passes stable reminder/coach IDs, and marks reminders complete only after provider acceptance. Its cron logs distinguish provider acceptance from phone receipt. It serializes overlapping cron requests within the Node process.
3. Ask users to open the Hub once so its service worker updates. Users whose old registrations were replaced must enable notifications again on their phone. Their old endpoint cannot be reconstructed from server data. The fix preserves registrations from then on.
4. Observe the next real reminder in Notification Status. Accepted without a phone acknowledgement is unconfirmed. No matched device requires re-enabling notifications; HTTP 404/410 requires a fresh subscription. Other HTTP failures appear per device. No test broadcasts were sent by development tests.

Older phone workers do not send acknowledgements until updated. Historical reminder keys are preserved: this update does not replay old sessions or infer delivery for earlier notifications. Coach sends with an uncertain result continue requiring an explicit check before composing another message.

## Validation

Run `npm install` and `npm test` (or `pnpm install` and `pnpm test`). Fourteen local tests cover HTTP routes, multiple devices, device reassignment, false success, expired subscriptions, safe roster updates during sends, retry cooldowns, duplicate IDs, durable acceptance records, authenticated acknowledgements, failed display calls, and offline acknowledgement replay. All provider requests are stubbed; no real push is sent.

## Central Logbook routing (December 2026)

The Logbook now sends new server-generated sign-out, sign-in, overdue, damage and maintenance notifications to this Hub first. Each recipient has a stable delivery ID. The Logbook only uses its separately registered legacy push devices if the Hub does not confirm acceptance for that recipient. If a Hub request times out after provider acceptance, a backup notification may duplicate the first; the Hub does not claim device receipt without acknowledgement.

The Hub and Logbook must have the same private `LOGBOOK_NOTIFY_SECRET` configured on Render. Never put its value in the repository or browser. The Hub rejects unauthenticated `app: "logbook"` sends. Signup continues to use its existing notification integration. The Hub notification status page includes Logbook deliveries.
