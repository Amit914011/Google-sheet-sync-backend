# External identity index rollout

The `unique_integration_sheet_external_record` index is declared in
`src/models/IntegrationRow.ts`, but it must not be created automatically as a
side effect of an application deployment.

Before creating it, use a read-only `mongosh` session against a verified
non-production copy or an approved production read-only connection. Do not
modify documents during this inspection.

## Duplicate identity inspection

~~~javascript
db.integration_rows.aggregate([
  { $match: { externalRecordId: { $exists: true } } },
  {
    $group: {
      _id: {
        integrationId: "$integrationId",
        sheetName: "$sheetName",
        externalRecordId: "$externalRecordId",
      },
      count: { $sum: 1 },
      documentIds: { $push: "$_id" },
    },
  },
  { $match: { count: { $gt: 1 } } },
]);
~~~

Any result blocks index creation. Do not merge or delete the returned
documents automatically.

## Invalid identity inspection

Inspect null, empty, non-string, non-finite numeric, and overlong values before
index creation:

~~~javascript
db.integration_rows.find({
  externalRecordId: { $exists: true },
  $or: [
    { externalRecordId: null },
    { externalRecordId: "" },
    { externalRecordId: { $type: "object" } },
    { externalRecordId: { $type: "bool" } },
    { externalRecordId: { $type: "date" } },
    { externalRecordId: { $type: "array" } },
    { externalRecordId: { $type: "objectId" } },
    { externalRecordId: { $type: "double" } },
    { $expr: {
      $and: [
        { $eq: [{ $type: "$externalRecordId" }, "string"] },
        { $gt: [{ $strLenCP: "$externalRecordId" }, 200] },
      ],
    } },
  ],
});
~~~

Whitespace-only strings require a separate review because the index treats
them as values while ingestion trims them and rejects the empty result:

~~~javascript
db.integration_rows.find({
  externalRecordId: { $type: "string" },
  $expr: { $eq: [{ $strLenCP: { $trim: { input: "$externalRecordId" } } }, 0] },
});
~~~

## Approval and rollback

1. Preserve the inspection output and obtain an explicit deployment decision.
2. Resolve or quarantine conflicts using an approved, record-preserving
   procedure; never delete or automatically merge historical rows.
3. Create the named index in a controlled migration/deployment step.
4. Verify it with `listIndexes()` and confirm the exact key pattern and partial
   filter.
5. Enable external-ID ingestion only after verification.
6. If the rollout must be reversed, remove only this named index through an
   approved operational procedure. Do not remove the existing
   `unique_integration_sheet_row` index.

The test connector disables `autoCreate` and `autoIndex`. Production connection
configuration currently does not explicitly disable them, so index creation
policy must be decided before deployment rather than left to model startup.

## Verified identity contract

The `integration_rows` collection has two identity paths:

1. Every row has the existing unique row identity
   `{ integrationId, sheetName, rowNumber }` from
   `unique_integration_sheet_row`.
2. When an integration has exactly one `external_record_id` mapping, ingestion
   resolves the configured source-column value from the incoming record. String
   values are trimmed; finite numeric values are converted to strings; empty,
   whitespace-only, non-finite, boolean, object, null, and over-200-character
   values are rejected. The row is then identified by
   `{ integrationId, sheetName, externalRecordId }`.

When external identity is configured, a valid external ID is required. An
existing external-ID row is updated even if its row number moved. If the
incoming row number belongs to an unrelated legacy row without an external ID,
or if the external ID and row number resolve to different records, ingestion
returns a deterministic conflict and does not merge, delete, or rewrite either
record. When no external-ID mapping is configured, ingestion uses only the
row-number identity and preserves legacy behavior.

`IntegrationRow` has no soft-delete or archived-row field. Historical rows
therefore remain in `integration_rows` and participate in both unique indexes;
archiving an integration does not remove its row identities. The application
does not automatically reconcile historical rows when an integration's
identity configuration changes.

## Exact index and safety gaps

The proposed index is:

```javascript
db.integration_rows.createIndex(
  { integrationId: 1, sheetName: 1, externalRecordId: 1 },
  {
    unique: true,
    name: "unique_integration_sheet_external_record",
    partialFilterExpression: { externalRecordId: { $exists: true } },
  },
)
```

It has no explicit collation or normalization option. For valid values produced
by current ingestion, its uniqueness scope matches the application filter:
integration, sheet name, and the trimmed external ID, with case preserved.
However, the raw MongoDB value is indexed. Existing values that differ only by
leading/trailing whitespace can occupy separate index keys while current
ingestion trims both to the same identity. Null, empty, non-string, and
overlong legacy values are also included by `$exists: true` and can either
block index creation or create identities that the application will never
validly produce. These are confirmed semantic differences, not evidence that
the database contains such records.

The existing row-number unique index also means an external-ID row cannot move
onto a row number already held by another row in the same integration and
sheet. Duplicate-key recovery in ingestion distinguishes the external and
row-number indexes where MongoDB supplies `keyPattern` or `keyValue`; a second
duplicate-key failure becomes a deterministic conflict. Unit tests do not
prove that historical database contents are safe for index creation.

Production `connectDB` sets the database name but does not explicitly set
Mongoose `autoIndex` or `autoCreate` to false. The test connector explicitly
sets both to false. Therefore, the production deployment must make an explicit
decision about startup index behavior before rollout; this document does not
authorize relying on model startup or changing that global policy.

## Non-destructive duplicate and malformed-value audit plan

Run only after an operator verifies the intended non-production database (or a
separately approved production read-only target). Before any query, confirm
that the URI was supplied by the approved operator without printing it, that
`db.getName()` is the expected database, and that the current user has no write
privileges. The expected application database name is
`google_sheets_automation`; a mismatch must stop the audit.

The target collection is `integration_rows`. The audit should inspect only
`integrationId`, `sheetName`, `externalRecordId`, `rowNumber`, and `_id`, and
should summarize counts and stable document IDs rather than return `record`
payloads or personal data.

### Raw duplicate groups

```javascript
db.integration_rows.aggregate([
  { $match: { externalRecordId: { $exists: true } } },
  {
    $group: {
      _id: {
        integrationId: "$integrationId",
        sheetName: "$sheetName",
        externalRecordId: "$externalRecordId",
      },
      count: { $sum: 1 },
      documentIds: { $push: "$_id" },
    },
  },
  { $match: { count: { $gt: 1 } } },
  { $project: { _id: 1, count: 1, documentIds: 1 } },
]);
```

Any result is a confirmed raw-key conflict and blocks index creation. Do not
delete, merge, reassign, or rewrite the returned records automatically.

### Application-normalized duplicate groups

This separate read-only check identifies values that the application trims to
the same identity even though the raw index keys differ:

```javascript
db.integration_rows.aggregate([
  { $match: { externalRecordId: { $type: "string" } } },
  {
    $set: {
      normalizedExternalRecordId: { $trim: { input: "$externalRecordId" } },
    },
  },
  {
    $group: {
      _id: {
        integrationId: "$integrationId",
        sheetName: "$sheetName",
        externalRecordId: "$normalizedExternalRecordId",
      },
      count: { $sum: 1 },
      documentIds: { $push: "$_id" },
      rawValues: { $addToSet: "$externalRecordId" },
    },
  },
  {
    $match: {
      $or: [
        { count: { $gt: 1 } },
        { "_id.externalRecordId": "" },
      ],
    },
  },
  { $project: { _id: 1, count: 1, documentIds: 1, rawValues: 1 } },
]);
```

These are confirmed application-identity conflicts or invalid normalized
values and require manual review even if the raw unique index would allow
them. The audit must separately report missing fields, nulls, empty strings,
whitespace-only strings, non-string BSON types, non-finite numeric legacy
values if present, and values over 200 Unicode characters. A record that is
only malformed but not duplicated is a confirmed invalid-value finding; a
record whose intended identity cannot be inferred is a manual-review finding.

Group every finding by `integrationId` and `sheetName`. Keep business payloads
out of reports. Preserve the query output in an access-controlled audit
location and record only counts, identity categories, and document IDs needed
for an approved remediation decision.

No repository command currently performs this audit. The existing test
database safeguards are validation-only and do not inspect a database; no
production or other live database was queried for this phase.

## Controlled rollout and recovery plan

The following is a proposed operational sequence and has not been executed:

1. Obtain explicit approval from the data owner, database operator, and
   deployment owner. Confirm the target database, backup/restore capability,
   maintenance window, write-pause or concurrency plan, and an approved
   record-preserving remediation process.
2. Keep external-ID readiness blocked. Do not enable imports, the scheduler, or
   any index startup automation while the audit is pending.
3. Run the read-only raw and normalized audits above, review every conflict,
   invalid value, null, empty value, and malformed type, and preserve the
   results. No cleanup is part of this phase.
4. If conflicts exist, stop index creation. Obtain a separate approved plan
   that may quarantine or otherwise preserve records without automatic delete,
   merge, reassignment, or data rewriting. Re-run both audits afterward.
5. After the audit is clean and approvals are recorded, create the exact named
   index with the `createIndex` operation shown above in a controlled migration
   or deployment operation. Do not run it as an incidental application-startup
   action.
6. Verify with `db.integration_rows.listIndexes()` that the name, key pattern,
   `unique: true`, and exact partial filter are present. Treat any mismatch as
   a failed rollout and keep readiness blocked.
7. Verify application readiness against a non-production test integration using
   mocked or separately approved read-only checks. External-ID ingestion may
   be enabled only after the database verification, application verification,
   and deployment approval all succeed.

Rollback cannot safely restore records changed by an unapproved cleanup. The
safe rollback for an index-only rollout is to keep external-ID ingestion
blocked and, under a separate operational approval, remove only
`unique_integration_sheet_external_record`; never remove
`unique_integration_sheet_row`. Restore the database from backup only under
the approved recovery procedure if any data-changing operation occurred.
Index removal alone does not resolve duplicate or malformed historical data.

Until the complete sequence is approved and verified, the readiness status must
remain `identityIndexStatus: "not_verified"` and external-ID imports must
remain blocked.

## Phase 11A final preflight review

**Verified from source:** The index declaration in `src/models/IntegrationRow.ts`
matches the proposed key, uniqueness, name, and `$exists` partial filter. The
application identity logic is in `src/controllers/ingestion.controller.ts`.
The application trims strings and converts finite numbers to strings before
using an external identity; MongoDB's raw unique index does not perform that
normalization.

**Not assessed — requires approved database audit:** duplicate counts,
malformed-value counts, row-number conflicts, historical identity transitions,
and whether the target database can accept the index. No database target was
provided for this review.

The earlier queries are strictly read-only, but the following limitations must
be addressed during the approved audit:

- The normalized duplicate pipeline detects groups with more than one record
  after `$trim`, but it does not flag a single non-empty value whose stored
  whitespace differs from its application-normalized form. Such values should
  be reported separately because ingestion would normalize a future matching
  value differently.
- The invalid-value query's `$type: "double"` condition is not a complete
  test for all unexpected numeric BSON types. The audit must report every
  present non-string type, including `int`, `long`, `decimal`, `double`,
  `bool`, `date`, `array`, `object`, `objectId`, and `null`; missing fields
  must be counted separately.
- MongoDB `$trim` should be treated as an audit approximation of JavaScript
  `String.trim()`. Any boundary cases involving unusual Unicode whitespace
  require manual review rather than an automatic go decision.
- The existing duplicate queries do not by themselves show row-number
  conflicts. The audit must include row numbers in duplicate groups and run a
  separate legacy-row check.

Use these additional read-only checks during the approved audit:

```javascript
// Missing versus explicitly present non-string values.
db.integration_rows.countDocuments({ externalRecordId: { $exists: false } });
db.integration_rows.aggregate([
  { $match: { externalRecordId: { $exists: true } } },
  { $group: { _id: { $type: "$externalRecordId" }, count: { $sum: 1 } } },
  { $sort: { "_id": 1 } },
]);

// Non-empty values whose stored representation changes under trimming.
db.integration_rows.find(
  {
    externalRecordId: { $type: "string" },
    $expr: {
      $and: [
        { $ne: ["$externalRecordId", ""] },
        { $ne: ["$externalRecordId", { $trim: { input: "$externalRecordId" } }] },
      ],
    },
  },
  { _id: 1, integrationId: 1, sheetName: 1, rowNumber: 1, externalRecordId: 1 },
);

// Legacy row-number collisions and external rows occupying the same scope.
db.integration_rows.aggregate([
  {
    $group: {
      _id: { integrationId: "$integrationId", sheetName: "$sheetName", rowNumber: "$rowNumber" },
      count: { $sum: 1 },
      documentIds: { $push: "$_id" },
      externalIds: { $addToSet: "$externalRecordId" },
    },
  },
  { $match: { count: { $gt: 1 } } },
  { $project: { _id: 1, count: 1, documentIds: 1, externalIds: 1 } },
]);
```

The raw duplicate pipeline should also include
`rowNumbers: { $addToSet: "$rowNumber" }` in its group and project that field
for review. The non-string type aggregation is a category summary; detailed
results should project only `_id`, scope fields, `rowNumber`, and the BSON type.
External IDs and document IDs are potentially sensitive and must be restricted
to the approved audit operator; final reports should contain category counts,
scope identifiers as permitted, and no `record` payloads. `rawValues` from the
normalized pipeline must not be copied into ordinary tickets or logs.

**Requires separate approval:** The database target, read-only credentials,
backup/recovery plan, conflict-remediation procedure, production Mongoose
startup-index policy, index creation, and post-creation verification all
require separate operational approval. Until those approvals and the complete
data audit succeed, the index rollout is not safe to declare complete.
