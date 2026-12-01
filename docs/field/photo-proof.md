# Photo checklists (proof photos for permits and QC)

Added 2026-12-01. A foreman or the office asks for photos on a job: "at least 10 of the 40 boxes
before cover-up". The crew takes them in the app, online or offline. Each photo lands in the job's
**Photos** folder with its caption, time, place and who took it. A foreman reviews them the same
day: **OK**, or **Flag** with a note, which tells the person who took it at once. When the count is
met, **Permit package** prints or saves every photo with its details for the permit or final.
Recording the matching inspection as passed is blocked until the photos are in, unless a foreman
waives the checklist with a reason.

## Using it

- **Job → Photos** (`#/jobs/<id>?tab=photos`): the job's checklists, short ones first, each with
  "7 / 10".
- **Add a photo checklist** (foremen and office). Fields:
  - name, plus "when": before cover-up, rough-in, service, final or other;
  - how many items (e.g. 40 boxes) and how many photos. If photos is left empty it's a quarter of
    the items;
  - due date, who takes them, and what to show.
  - Templates are offered: box cover-up, panel and service, final devices.
- **Take photo / From library** (crew).
  - Type a label first ("Kitchen") and each photo is captioned "Kitchen · Box cover-up photos #7".
  - Photos are downscaled to a 2048 px JPEG, stamped with the time and the phone's location (if
    allowed), and saved on the phone.
  - They upload when there's a connection: right away, on the next "online", or within a minute
    (`startProofUploader` in app.js).
- **Review** (foremen and office): "N photos to review" walks through them one by one: OK / Flag /
  Skip. Flagged photos don't count toward the checklist.
- **Waive** (foremen and office): with a reason; shown on the checklist and in the audit log.
- **Permit package**: a printable page (Print / Save as PDF, also in the iOS app) with:
  - job, address, customer, permit number and the company's licence;
  - each photo with its caption, time, who took it and where.

## The inspection gate

Recording an inspection as **passed** or **partial** is refused (409 `photos_missing`) while any
checklist on that job gating that inspection type is short and not waived.

- Before cover-up and rough-in checklists gate the **rough-in** inspection.
- Service gates **service**; final gates **final**.
- A checklist can name a different inspection, or "none" for photos only.

Booking an inspection is never blocked. The app checks first and shows what is short
(`inspectionShortfalls`), and the server checks again on every path: REST, sync and API keys
(`photoProofGate` in `server/src/services/write-guards.js`).

## Data

- `photoRequirements`: synced collection, table `photo_requirements` (migration 0187).
  - Fields: `{ jobId, title, stage, inspectionType, total, need, dueDate, assignees, instructions, waiver }`.
  - Read: jobs/today. Write: managers only (`managerWrite`).
- Photos are rows in `files` (migration 0185) with the proof columns from migration 0188:
  - `req_id`, `caption`, `taken_at`;
  - `geo {lat,lng,acc}`;
  - `taken_by`: the uploader's employee id, stamped by the server, never a header;
  - `review` (pending/ok/flagged), `review_note`, `reviewed_by`, `reviewed_at`.
- Constraints: a proof photo must have a job; a review needs a requirement.

## API

| Route | Who | What |
| --- | --- | --- |
| `POST /api/v1/files` + `X-Proof-Req`, `X-Caption`, `X-Taken-At`, `X-Geo` | anyone with jobs | Upload a checklist photo. The checklist must be on `X-Job-Id` (else 404). The upload must be an image (else 415). Category defaults to `photos`. The same bytes twice on the same checklist come back as the same photo. |
| `PATCH /api/v1/files/:id` `{ caption }` | the person who took it, or a manager | Change the caption. |
| `POST /api/v1/files/:id/review` `{ status: ok\|flagged\|pending, note }` | foremen, office, admin, owner | Review a photo. Flagged needs a note and notifies the person who took it (`photo_flagged`, link to the checklist). Audited as `file.review.*`. |

## Code

- `electrical-app/js/lib/photo-proof.js`: the pure rules, shared with the server:
  - `proofProgress`, `proofShortfalls`, `requirementProblems`, `cleanRequirement`;
  - `jobProof`, `toReview`, `suggestNeed`, `STAGES`.
- `electrical-app/js/lib/photo-proof-ui.js`: the job's Photos section:
  - capture (`shrinkPhoto`, `hereNow`), review, waiver and the permit package;
  - `inspectionShortfalls` (used by `modules/compliance.js`);
  - `startProofUploader`.
- `electrical-app/js/lib/files-api.js`: `proofHeaders`; the queue keeps `proof`; `caption` and
  `review` on both backends; `INFLIGHT` so Files and the checklist never send the same queued photo
  twice.
- `server/src/routes/v1/files.js` (upload, caption, review), `server/src/services/files.js`
  (`readProofHeaders`, `proofView`), `server/src/services/write-guards.js` (`photoProofGate`).
- Tests:
  - `electrical-app/tests/photo-proof.test.mjs`;
  - `server/test/photo-proof.test.js`, covering crew can't set checklists, the stamped
    taken-by, wrong job, non-image, dedupe, review rights, the flag notice, and the gate over REST
    and sync and with a waiver.

## Not yet

- **Push to the phone.** The flag notice reaches the in-app bell and the email digest. iOS push
  needs Apple push notifications set up (gap analysis item 18).
- **Original camera data.** EXIF from the camera is not kept (the downscale drops it). The time and
  place are what the phone reported when the photo was saved.
- **Photo of each item.** There is no per-box numbering ("box 17 of 40"). The count is photos, not
  items.
- **A notice to the foreman** for each new photo. That comes with the "watch a worker"
  notifications.
