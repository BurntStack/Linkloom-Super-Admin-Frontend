# Super Admin console: what it needs from the backend

The console already calls the `/v1/admin/...` endpoints. What's missing is mostly **fields in the responses**.
Where a field is missing, the screen shows "—" or "Not sent by the API" instead of the designed content.
Field names below are the ones the console reads first (`src/lib/model.js`); other common spellings are also accepted.
Money is always integer paise (or `{ amount, currency }`). Dates are ISO 8601.

**Rule for every admin write:** accept `reason` (and optional `note`) in the body and write it to the audit log.

---

## 1. Must fix (blocks core work)

| # | Area | Problem today | What's needed |
|---|---|---|---|
| 1 | Campaigns | New briefs go straight to `moderationStatus: "live"`, so nothing ever waits for admin approval | New briefs start as `moderationStatus: "pending_review"` and stay out of `GET /v1/campaigns/` until `POST /v1/admin/campaigns/<id>/approve/`. Admin campaign records must include `moderationStatus` (the public API has it, the admin one doesn't seem to) |
| 2 | Campaigns | Briefs like "nude video" / "Blue film" went live unreviewed | Same as #1; also return them with `filter=pending` |
| 3 | Accounts | Account actions need the **user id**, which records often don't include | Every creator/brand record (list and detail) includes `userId` |
| 4 | Accounts | The console can't always tell whether an account is suspended | `status: "active" \| "suspended"` on creator/brand records, plus `suspension: { at, by, reason }` |
| 5 | Password reset | No reason is stored; the admin can't see where the link went | `POST /v1/admin/users/<user_id>/password-reset/` accepts `{ reason, note }`, logs it, and returns `{ sentTo: "ma•••@domain.in", expiresAt }` |

---

## 2. Command (home) — `GET /v1/admin/system/dashboard/`

```json
{
  "creators": { "active": 0, "suspended": 0 },
  "brands": { "active": 0, "suspended": 0, "unverified": 0 },
  "liveOrders": 0,
  "ordersByPhase": { "funded": 0, "in_progress": 0, "submitted": 0, "revision": 0, "approved": 0, "disputed": 0 },
  "escrowHeld": 0,
  "commissionPct": 0,
  "gatewayPct": 2
}
```
The home screen also reads pending verifications, open abuse reports, open disputes, open bid alerts and the last 5 audit entries (shapes below).

## 3. Notifications (the bell)
Each item: `id, title, body, kind (verify|report|dispute|bids|payment|campaign|audit), createdAt, read, targetType, targetId`.

## 4. Verification desk — `/v1/admin/verifications/`
- List filters: `status=pending|decided`, `kind=creator|brand`; `meta.counts: { all, creator, brand }` (pending).
- Every record, list **and** detail:
  - `kind, name, submittedAt, slaDueAt (optional), note, account (profile id), userId, decidedAt, decidedBy { name }, rejectionReason`
  - Creator: `id_doc { type, masked, name, dob, match: ok|mismatch|under18 }`, `pan { masked, name, match }`,
    `bank { kind: UPI|Bank, masked, holder, ifsc, match }`, `selfie { liveness: passed|failed, faceMatch: 0-100 }`,
    `socials [{ platform, handle, followers, linked, accountAge }]`
  - Brand: `business { legal, gstin, gstinStatus, pan, panFromGstin, cin }`, `person { name, designation, mail, mailVerified }`, `billing { address, email }`
  - `documents [{ id, label, url (signed), expiresAt }]`, `checks [{ key, label, status, blocking, message }]`
- Writes: approve `{ note }` · reject `{ reason, note }` · request-info `{ items, message }` where items are
  `id|pan|bank|selfie|soc` (creator) or `gst|pan|cin|per|mail|bill` (brand). Tell the applicant by SMS and email.

## 5. Accounts — `/v1/admin/users/...`
- **Creator** (list + detail): `id, userId, name, handle, email, city, status, kycStatus (verified|under_review|action_needed|rejected|not_started), joinedAt, lastActiveAt, followers, engagementRate, rating, completedJobs, totalEarned, badges [names], tags [category names], featured, reportCount, suspension`
  - Detail also: `orders [{ id, title, amount, phase, brand { id, name } }]`, `abuseReports [report]`
  - List filters: `q, status, kyc=not_verified, badge, featured=true, hasReports=true`; `meta.total`
- **Brand** (list + detail): `id, userId, name, contact, email, emailVerified, legalName, gstin, gstinVerified, pan, cin, city, status, verificationStatus, joinedAt, postsLast30, postsMonthlyAvg, totalSpent, openCampaigns, reportCount, suspension`
  - Detail also: `campaigns [campaign]`, `postingDaily [{ date, count }]` (last 30 days), `abuseReports`
  - List filters: `q, status, verified=true|false, postingSpike=true, hasReports=true`
- `PATCH creators/<id>/` accepts `{ badges }`, `{ tags }` or `{ featured }` on their own, plus `reason`.
- Sessions: items `id, userAgent, ip, city, createdAt, current`; `sessions/revoke/` accepts `{ reason }` (all) or `{ sessionId, reason }` (one device).
- Suspend `{ reason, note }`, reactivate `{ reason, note }`.
- Audit log filter `targetId=<id>` for the account's "Admin history".

### Delete a creator or brand account

- Implement `DELETE /v1/admin/users/{userId}/` with a JSON body such as `{"reason":"User requested deletion"}`. Resolve the authenticated user's account-management role on the server and allow only `super_admin`. The path takes the target's user ID. Reject targets outside the creator and brand account types.
- Return `204 No Content` once deletion is durably committed, existing sessions and refresh tokens can no longer access the account, and account queries exclude it. The current UI treats a successful response as completed deletion. Queue slow cleanup durably in the same transaction if needed.
- Record the actor, target user ID, reason, and time in the audit log. Concurrent requests and retries after a lost response must produce one deletion and one audit event. Repeating an already committed deletion may return 204.
- Use the existing JSON error envelope with a human-readable message. Return 400 for a missing reason, 401 for an unauthenticated caller, 403 for insufficient permission, 404 for an unknown user, and 409 if an open order or escrow obligation blocks deletion. Preserve transaction and audit history.
- Measure the requested **under 10 ms** target from browser request dispatch to response receipt. Report server request duration separately, including authorization and database commit. As a proposed benchmark, report p50, p95 and p99 under representative load, with client region, concurrency and cold-start results. Network latency can exceed the target on its own.
- Verify with disposable creator and brand accounts. Cover authorization failures, blocked deletion, duplicate submissions, session invalidation and read-after-delete. Include timing results with the backend implementation.

### Add a creator or brand account

The Accounts screen has an **Add user** button (Super admin only). It calls:

```
POST /v1/admin/users/
{
  "accountType": "creator" | "brand",
  "fullName": "Asha Rao",                 // the creator, or the brand's contact person
  "brandName": "Acme Foods",              // brands only
  "email": "asha@example.com",            // lower-cased by the console
  "phone": "9876543210",                  // optional; 10 digits, may start with +91
  "sendInvite": true,                     // true: email a set-password link; false: "password" is given
  "password": "temporary-pass",           // only when sendInvite is false; min 8 characters
  "reason": "Onboarding a partner: ...",
  "note": "..."
}
```

- Allow only `super_admin`; return 403 for other roles.
- Create the user with role `creator` or `brand`, plus its creator or brand profile, exactly as the website's sign-up would. Do **not** mark KYC or business verification as done.
- `sendInvite: true`: email a single-use link to set the password (expiry of your choosing). `sendInvite: false`: set the given password and require a change at first sign-in (for example `mustChangePassword: true`). Never email the temporary password.
- Return `201` with `{ userId, profileId, accountType, email, inviteSentTo?, inviteExpiresAt? }`. The console opens the new account's page using `profileId`.
- Errors in the usual envelope: 400 with field errors in `details` (`email`, `phone`, `password`, `brandName`, `fullName`), 409 if the email (or phone) is already used by any account, including a deleted one that still holds it.
- Audit log: action `account.create` with actor, new user ID, account type, reason and note. Never log the password.

#### Onboarding details with the new account (`profile`)

The Add user sheet now collects the whole onboarding and sends it in the same call as `profile`. Empty fields are left out.

Creator `profile` (same fields as `PATCH /v1/creators/me/`):
```
displayName, bio, location (city), languages [names], categories [names], dob (YYYY-MM-DD), gender
  (female | male | non_binary | other | prefer_not_to_say), primaryPlatform (instagram | youtube),
instagram { handle, followersCount, avgViews, engagementRate }, youtube { handle, url, followersCount, avgViews },
upiId, packages (up to 10) [{ title, platform, deliverables, price (paise, 100000-10000000), deliveryDays (1-90), active }], portfolio [{ url, title }]
bio up to 2000 characters. The phone goes at the top level only, never also in profile.
```
Brand `profile` (same fields as `PATCH /v1/brands/me/`):
```
name, contactName, email, phone, legalName, industry, website, about, gstin, stateCode (first 2 digits of the GSTIN),
billingAddress, city, instagram (handle), linkedin (URL)
```
- Validate `profile` with the same serializers the apps use, in the same transaction as the account. If any field is invalid, create nothing and return 400 with the field errors under `details.profile.<field>` (or `details["profile.<field>"]`).
- Mark onboarding as complete when the required onboarding fields are present, so the person lands in the app instead of the onboarding screens. Otherwise they finish the missing steps themselves.
- Do not mark KYC, follower counts or the business check as verified: they stay with the verification desk.
- Creators must be 18 or older. Refuse a `dob` under 18 with a field error.
- Include the saved `profile` in the audit entry (never the password or UPI ID in full).
- Until this is built, a `profile` the backend refuses as an unknown field makes the console offer "Add the account without them".

## 6. Marketplace / moderation
- Campaign: `id, title, brand { id, name }, platform, budgetMin, budgetMax, bidCount, createdAt, closesAt, status (lifecycle), moderationStatus (pending_review|live|flagged|hidden|rejected|removed), flagCount, ruleBroken`.
- Bid alert: `id, pattern, detail, risk (0-100), accounts, createdAt, status`.
- Abuse report: `id, type (profile|message|content|review|campaign), severity (high|medium|low), count, excerpt, target (label), targetId, reporter { name }, reason, createdAt, status`.
- Review: `id, brand { name }, creator { id, name }, rating, text, createdAt, orderId, status`.
- Categories: `id, name, creatorCount`; rename via `PATCH { name }`; merge body `{ targetId }`.

## 7. Orders, disputes, finance
- Order: `id, title, amount, phase, brand { id, name }, creator { id, name }, fundedAt, dueAt, releasedAt, refundedAt, disputeId, breakdown { price, commission, gateway, creatorGets, linkloomNet }, timeline [{ at, phase, text, by }]`.
- Dispute: `id, order { id, title, amount, brand, creator }, openedAt, openedBy (creator|brand), claim, evidence [labels], response, status, outcome, slaDueAt, kind ("payment" for payout complaints)`.
- Payout: `id, creator { id, name }, amount, orderId, paidAt, method, utr, status`.

## 8. Audit log
- Entries: `id, createdAt, actor { name }, action (e.g. account.suspend), targetType, targetId, target (label), reason, prevHash, hash`.
- `audit-log/verify/` returns `{ valid, count, brokenAt }`.

## 9. Support tickets — `/v1/admin/support/tickets/` (not built yet; the screen says "not connected" until it is)
- List filters: `status (open|waiting_on_user|resolved|closed), topic, role (creator|brand), priority, assignee (me|<adminId>|none), q`.
- Ticket: `id, number (shown as LL-<number>), topic (payments|deal|account|marketplace|bug|other), subject, status, priority (low|normal|high|urgent),
  user { id, name, email, role, profileId, accountStatus }, order { id, title, status, amount } (optional), assignee { id, name },
  waitingSince, createdAt, updatedAt, lastMessage { text }`.
- Detail also: `messages [{ id, author (user|admin|system), adminName, internal, text, createdAt, attachments [{ uploadId, fileName }] }]` — internal notes only for admins.
- Writes: `reply/ { message }` (status → waiting_on_user, user notified) · `notes/ { message }` (same field name as the website's `messages/ { message }`) · `assign/ { adminId | "me" | null }` · `PATCH { priority?, status? }`.
- Every write goes in the audit log as `support.reply|note|assign|priority|resolve|close|reopen`.
- `GET /v1/admin/system/counts/` should include `support: { open }` (sidebar badge); notifications for new tickets use `targetType: "support_ticket", targetId`.
- Attachments open through `GET /v1/uploads/<id>/download-url/`, which must allow admins.

## 10. Accounts with no verification request (Accounts → creator or brand page, "Verification" card)
A creator can sign up and browse, but cannot bid, accept offers or pitch brands until a Super admin approves its ID
check. Brands: the business check is switched off in the brand app for now, so brands must NOT be refused with
`KYC_REQUIRED` (creating a campaign, sending an offer, checkout) until it comes back.
For an account that never sent a request, the console offers two actions (both take the **user id**):
- `POST /v1/admin/users/<user_id>/kyc/remind/` `{ message, reason }` (creators only for now): send the message to the user as an in-app
  notification (type `kyc_reminder`, opens the verify screen) and by email/SMS. Audit action `verification.remind`.
  Roles: super_admin, trust_safety.
- `POST /v1/admin/users/<user_id>/kyc/approve/` `{ reason, note }`: set the account's KYC status to `verified` without
  documents (same effect as approving a request: `GET /v1/kyc/` status and the user's `kycStatus` become `verified`, a
  `kyc_verified` notification goes out). Audit action `verification.approve_direct` with the reason. Role: super_admin only.
- Creator and brand records (list and detail) should carry the KYC status as `kycStatus` / `verificationStatus`
  (`not_started | in_progress | pending | verified | rejected`).
- When "Ask for more info" was used, return the requested steps as `requestedItems` on the verification record.

## 11. Everything a creator entered, on the admin creator record
The creator page in the console now has a **Profile** section showing all the details a creator filled in, plus an
"Everything else on file" list of any other field the record carries. For it to be complete:
- `GET /v1/admin/users/creators/<id>/` should return every field the creator saves through `PATCH /v1/creators/me/`:
  `displayName, bio, categories, location, primaryPlatform, languages, instagram, youtube` (each `{ handle, followersCount,
  avgViews, engagementRate }`), `upiId, phone`, the photo URL, and `packages` (`{ title, platform, deliverables, price (paise), deliveryDays, active }`).
- Also the account: `user { id, email, fullName, phone, dateJoined, lastLogin }`.
- **Not stored on the server yet** (the creator app keeps them only on the creator's phone, so no admin can see them):
  date of birth (`dob`), `gender`, and portfolio links (`portfolio: [{ url, title }]`). Please add these to the creator
  profile, accept them on `PATCH /v1/creators/me/`, and return them to admins. `phone` too, if it isn't stored yet.

## 12. Followers and full details on the account pages, without the public profile
Until section 11 is done, the console fills gaps on creator and brand pages from the public profiles
(`GET /v1/creators/<id>/`, `GET /v1/brands/<id>/`, `GET /v1/creators/?limit=100`). That stopgap has limits that only the
admin endpoints can fix:
- **Unapproved creators**: the creators an admin most needs to check are the ones waiting for approval, and those may be
  hidden from the public endpoints. Their followers and details then show as "Not filled in".
- **Private fields** (phone, UPI ID, full name, date of birth, gender) are, correctly, never on the public profile. Admins
  see them only if `GET /v1/admin/users/creators/<id>/` returns them (section 11).
- **Accounts list**: please put `followers` (total across platforms), `handle` (primary platform) and `city` on every
  item of `GET /v1/admin/users/creators/`. The console now takes them from the first 100 public creators only.
- **Gender filter**: the Accounts list has Female / Male filters for creators. It sends `?gender=female|male` to
  `GET /v1/admin/users/creators/` and also checks `gender` on each item, so please store `gender` (section 11), return
  it on every list item, and accept the `gender` query parameter.
- **Followers per platform** on the admin creator record: `instagram` and `youtube` as `{ handle, url, followersCount,
  avgViews, engagementRate, verified }`, plus a total `followers` and `engagementRate`.
- **Public-profile fields** on the admin creator record too: `slug, verified, rating, reviewCount, repliesWithin,
  gallery [{ url, title }]`, the photo URL (`avatarUrl`).
- **Brand detail** `GET /v1/admin/users/brands/<id>/` should return everything a brand saves through `PATCH /v1/brands/me/`:
  `name, about, website, industry, legalName, gstin, billingAddress, stateCode, contactName, phone, email, logoUrl,
  instagram, linkedin` and any other social links, plus `user { id, email, fullName, phone, dateJoined, lastLogin }`.
