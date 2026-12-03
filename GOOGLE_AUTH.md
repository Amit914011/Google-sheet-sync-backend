# Google Sheets authentication boundary

The application stores only `googleCredentialRef` on an integration. It never
stores an access token, refresh token, service-account private key, or OAuth
secret in an integration document or API response.

The approved product model is a service account for centrally managed company
spreadsheets. Per-user OAuth remains out of scope. The provider remains
injectable and the default provider fails closed when the approved
deployment-injected credential file is absent or invalid.

Until then, connection tests return `not_configured` and manual/scheduled sync
is blocked. Tests use injected providers and transports only; they do not read
environment secrets or call Google.

## Phase 6 decision support (historical pre-approval baseline)

The following section records the read-only baseline before the service-account
decision was approved. Phase 7B supersedes its unresolved decision statements;
the operational and safety limitations remain applicable.

### Verified current architecture

- The backend uses an injectable `GoogleCredentialProvider` with
  `isConfigured()` and `getAccessToken(reference?)` methods.
- `RetryingGoogleSheetsClient` owns the bounded three-attempt read flow and a
  ten-second request timeout. Its transport classifies authentication,
  permission, not-found, rate-limit, transient, and invalid-response failures.
- Integrations contain only non-secret configuration: `spreadsheetId`,
  `dataRange`, `googleCredentialRef`, sheet name, header row, mappings, and
  polling policy.
- `POST /api/v1/integrations/:id/test-connection` and
  `GET /api/v1/integrations/:id/sync-readiness` are protected by the existing
  admin session and CSRF middleware where applicable.
- Readiness performs a bounded header-range read only. It does not call
  ingestion, write business records, advance cursors, or start the scheduler.
- Manual and scheduled sync share the readiness gate. External-ID integrations
  remain blocked while the index status is `not_verified`, as required by
  `INDEX_ROLLOUT.md`.
- The scheduler is disabled unless `ENABLE_SYNC_SCHEDULER=true`. Its lock is
  process-local and does not provide cross-instance exclusion.
- The backend has no Google authentication library, OAuth callback route,
  refresh-token store, service-account key loader, or secret-manager adapter.
- The backend package has no lint script. The frontend has no Google credential
  handling and does not store tokens in browser storage.

### Authentication options

#### A. Service account

This model fits an application that accesses a known set of shared spreadsheets
using one server identity. Each spreadsheet owner must share the spreadsheet
with the service account's Google identity, with the minimum required access.
Administrative setup requires creating or selecting a Google Cloud project,
enabling the Sheets API, creating a service identity, granting only the
required scope, and sharing each target spreadsheet with that identity.

The private key must remain in deployment-only secret configuration or an
already approved secret manager. It must never be stored in an integration
document, returned by the API, sent to the frontend, or written to logs.
Rotation means provisioning a replacement key, validating it with a read-only
test, switching the deployment reference, and revoking the old key. Access is
revoked by removing the service identity from the spreadsheet or disabling the
credential.

Limitations: a service account cannot automatically access arbitrary files in
an employee's personal Google account. Every spreadsheet must be shared with
the service identity, and one shared identity may be unsuitable where each
user's Google permissions must be enforced independently.

#### B. User OAuth

This model fits a product where each signed-in user must authorize access to
spreadsheets available through that user's Google account. It requires Google
Cloud OAuth client configuration, consent scopes, a protected callback route,
state and redirect-URI validation, and a mapping between the application user
and the authorized Google account.

Refresh tokens must be stored server-side in an approved encrypted credential
store or equivalent. They must not be placed in ordinary integration
documents, browser storage, API responses, or logs. Access tokens should be
short-lived and obtained only when needed. Revocation, consent removal,
expired grants, account changes, and reauthorization must be represented as
safe readiness failures rather than silently falling back to another identity.

Limitations: OAuth adds callback, consent, token lifecycle, per-user
authorization, revocation, and operational complexity. The current repository
does not provide the required persistent refresh-token store or OAuth routes.

### Decision required before implementation

The repository does not establish whether spreadsheets are administrator-owned
shared resources or user-owned resources. The product owner must approve one
of these choices:

1. Service account for explicitly shared spreadsheets; or
2. User OAuth for per-user Google authorization.

Do not implement both models speculatively. The choice determines credential
ownership, integration authorization, revocation behavior, required routes,
and the minimum secret-management capability.

### Secret-management assessment

The current repository establishes only ordinary process environment loading
through `dotenv` and the validated variables in `src/config/env.ts`. It does
not establish a hosted secret manager, encrypted credential database, or
deployment-injected Google secret. `.env` is suitable only for local
development secrets if it is excluded from version control and protected by
the developer environment; its contents must never be committed or printed.

Practical options are:

- Service account: deployment-injected secret variables or an approved
  deployment secret manager, containing the key material outside MongoDB.
- User OAuth: an approved encrypted persistent credential store is required
  for refresh tokens. Environment variables alone are not a safe multi-user
  refresh-token store.
- Future secret manager: may be adopted only after availability, access
  policy, rotation, outage behavior, and audit responsibilities are approved.

No secret manager is currently verified as available, so no provider or
credential storage should be implemented yet.

### Configuration names to reserve

These names describe configuration boundaries only; no values are present in
this document and none should be added until the auth model is approved:

- Common: `GOOGLE_SHEETS_AUTH_MODE`, `GOOGLE_SHEETS_API_TIMEOUT_MS`, and a
  deployment-controlled enablement setting separate from integration data.
- Service account: a server-only credential reference such as
  `GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_REF`, resolved by the deployment secret
  mechanism. Do not put a private key value in an integration or frontend.
- OAuth: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET_REF`,
  `GOOGLE_OAUTH_REDIRECT_URI`, and approved scope configuration. Refresh tokens
  require encrypted persistent storage, not an environment variable.

These are planning names, not an implementation contract. They must be
finalized with the selected authentication model and deployment owner.

### Local development setup

Until a model and secret mechanism are approved:

1. Keep the default credential provider unconfigured.
2. Use the injected fake credential provider and transport in tests.
3. Use a local or test-only integration fixture with no production spreadsheet
   identifiers or credentials.
4. Verify the connection-test response is `not_configured` when no provider is
   installed.
5. Do not enable `ENABLE_SYNC_SCHEDULER` and do not use `Sync now` for live
   data.

After approval, configure only the selected provider in a local secret store
outside source control, use a spreadsheet explicitly authorized for local
testing, and perform only a read-only header-range test before any import
approval.

### Deployment, rotation, and revocation

Deployment must validate the selected provider before enabling live reads and
must fail closed when credentials are absent, malformed, expired, or revoked.
Credential diagnostics must expose only a sanitized status such as
`not_configured`, `permission_denied`, or `transient_failure`.

Before live import, the operator must separately verify the external-ID index
rollout described in `INDEX_ROLLOUT.md`. A successful Google connection does
not prove database identity safety. The scheduler must remain disabled until
both the provider and the approved database readiness procedure are complete.

Rotation must be tested with a read-only connection, switched without exposing
the old or new secret, and followed by revocation of the old credential. OAuth
revoke/expiry events must invalidate the server-side grant and return the
integration to a blocked readiness state.

### Required tests before live connectivity

- Provider absent, malformed, expired, unauthorized, and revoked.
- Service-account sharing failure, if that model is selected.
- OAuth consent, callback state, redirect validation, token refresh, revoke,
  and per-user authorization, if that model is selected.
- Successful mocked read-only header read and correct sheet/tab selection.
- Missing spreadsheet, missing tab, invalid header, invalid mapping,
  permission denial, rate limiting, timeout, and bounded retry behavior.
- Secret redaction from API responses, audit metadata, logs, and errors.
- Connection test never invokes ingestion or changes cursors/business records.
- Readiness blocks manual and scheduled sync when credentials or index rollout
  are not ready.
- Existing Phase 2.1, Phase 3, and Phase 4 regression suites remain green.

### Explicit limitations

- No real Google connection is verified by this repository state because no
  approved credentials or authentication model is available.
- Mocked provider tests cannot prove spreadsheet sharing, OAuth grants,
  deployment secret handling, or production database index safety.
- The current process-local scheduler lock does not protect against overlap
  across multiple backend instances.
- No production records, Google rows, or database indexes may be touched until
  the authentication model, secret mechanism, and index rollout are separately
  approved.

## Phase 7A decision checklist and conditional plan (historical planning record)

This section records the planning state before the service-account decision was
approved. It did not add configuration or authorize Google connectivity.

### Decisions that remain unresolved

- **Spreadsheet ownership:** unresolved whether the application reads a
  centrally managed set of spreadsheets shared with one application identity,
  or private spreadsheets owned by individual application users.
- **Authentication model:** unresolved between a service account and per-user
  OAuth. Do not implement both speculatively.
- **Credential storage:** unresolved. The repository has process-environment
  loading through `dotenv`, but no verified deployment secret manager or
  encrypted token store.
- **Google Cloud ownership and setup:** unresolved project owner, Sheets API
  enablement, minimum scope approval, service-account sharing permissions, and
  OAuth consent/redirect configuration.
- **Tenant isolation:** unresolved whether integrations may be used by more
  than one application user or tenant. This must be decided before OAuth
  grants or credential references are associated with integrations.
- **Rotation ownership:** unresolved operator responsible for key/token
  rotation, revocation, outage response, and reconnect approval.

The decision record must identify the selected model, storage mechanism,
Google Cloud project owner, minimum scope, spreadsheet permission model, and
isolation boundary before implementation begins. No project ID, redirect URI,
credential value, private key, token, or unsupported environment variable is
specified here.

### Conditional path A: service account

Use this path only if the product owner confirms that the application accesses
centrally managed spreadsheets and every target spreadsheet can be explicitly
shared with one server identity.

Proposed components, subject to approval:

1. Add a server-only credential adapter behind the existing
   `GoogleCredentialProvider` in `src/services/google-sheets.service.ts` (or a
   narrowly separated provider module). The adapter would obtain short-lived
   access tokens using the approved deployment secret/reference and the minimum
   Sheets read scope.
2. Extend `src/config/env.ts` only with finalized, approved configuration
   names. The current planning name `GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_REF`
   is not yet an implementation contract.
3. Keep `googleCredentialRef` as a non-secret selector only. Never place key
   JSON or private-key material in an integration document, API response,
   frontend code, audit event, or log.
4. Keep the existing protected connection-test and readiness routes in
   `src/routes/v1/integrations.ts`; the provider must be exercised only by the
   bounded read-only path before import approval.

No new dependency is currently approved. If the selected implementation needs
an official Google authentication library, dependency approval and lockfile
review are prerequisites.

Required controls and tests include missing/malformed credential handling,
scope and spreadsheet-sharing failures, token redaction, bounded retries,
read-only connection verification, and proof that authentication setup never
calls ingestion or advances cursors. Manual setup requires Google Cloud
project/API approval, service-identity creation, minimum-scope approval,
spreadsheet sharing, deployment secret injection, read-only validation, and a
separate index-rollout approval.

Rollback is to disable the provider or restore the previous deployment secret
reference, leave the default provider fail-closed, revoke the old credential,
and keep business records and indexes unchanged.

### Conditional path B: per-user OAuth

Use this path only if the product owner confirms that users must authorize
spreadsheets available through their own Google accounts and approves the
additional per-user isolation model.

Proposed components, subject to approval:

1. Add protected authorization initiation and callback routes alongside the
   existing authentication middleware. Validate state, redirect URI, signed-in
   application user, callback errors, and replay/expiry behavior.
2. Add an approved server-side encrypted refresh-token store. The current
   integration model and `googleCredentialRef` field are not sufficient for
   storing OAuth grants; tokens must not be put in MongoDB integration
   documents, browser storage, API responses, or logs unless a separate
   encrypted credential design is approved.
3. Add a credential-provider implementation behind
   `GoogleCredentialProvider` that resolves the authorized account for the
   integration, refreshes access tokens as needed, and reports revoked,
   expired, or unauthorized grants as sanitized readiness failures.
4. Extend `src/config/env.ts` only with finalized OAuth client and redirect
   configuration. The planning names `GOOGLE_OAUTH_CLIENT_ID`,
   `GOOGLE_OAUTH_CLIENT_SECRET_REF`, and `GOOGLE_OAUTH_REDIRECT_URI` are not
   yet implementation contracts.
5. Preserve admin authorization, CSRF protections, readiness checks, and the
   existing frontend session model. The frontend must receive only sanitized
   connection/authorization state, never token material.

No OAuth token store, callback route, or dependency is currently present or
approved. Required tests include state binding and expiry, redirect allowlist,
account-to-integration authorization, token refresh and revocation, reconnect,
secret redaction, callback failure handling, and proof that authorization
setup never invokes ingestion or changes business records. Manual setup
requires Google Cloud consent configuration, approved redirect URI, minimum
scope approval, encrypted-storage/key-management approval, and an explicit
multi-user isolation review.

Rollback is to disable the OAuth connection flow, revoke active grants through
the approved operator process, mark affected integrations unavailable, and
preserve stored business records. Token deletion or key destruction must follow
the approved retention and recovery procedure rather than an ad hoc cleanup.

### Safety gates that remain mandatory

- `DefaultCredentialProvider` remains unconfigured and fail-closed by default.
- `assessSyncReadiness` remains the gate for both manual and scheduled sync.
- Integrations mapping `external_record_id` remain blocked while the index
  status is `not_verified`; authentication success does not change that.
- `ENABLE_SYNC_SCHEDULER` remains false by default, and the scheduler is not
  enabled as part of authentication setup.
- Authentication setup must not import business rows, advance cursors, or
  modify sync runs as an incidental side effect.
- A successful read-only connection test does not authorize bulk import,
  historical reconciliation, scheduler activation, or index creation.

## Phase 7B approved service-account implementation

The current approved product decision is a service account for centrally
managed company spreadsheets. Per-user OAuth and user-specific Google
authorization remain out of scope. The implementation uses deployment-injected
server-side credentials only; the browser never receives credentials or Google
access tokens.

### Configuration

The backend accepts one server-only configuration variable:

- `GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_FILE`: absolute or deployment-resolved
  filesystem path to a service-account JSON file. The file must contain a
  non-empty `client_email` and PEM `private_key`. The value is a path, not the
  JSON contents. The deployment must provide the file outside the repository
  with permissions restricted to the backend process.

The placeholder is present in `.env.example`; the actual file and path must be
provided by the deployment environment. `googleCredentialRef` remains a
non-secret integration field and does not contain or resolve private key
material. No real path or credential value is configured in this repository.

The provider requests only
`https://www.googleapis.com/auth/spreadsheets.readonly`. It does not request
Drive access or spreadsheet-writing permissions.

### Runtime behavior

`ServiceAccountCredentialProvider` is wired behind the existing injectable
`GoogleCredentialProvider`. It parses the configured file without logging its
contents, creates a Google auth client lazily, caches the client in memory, and
returns only a short-lived access token to the existing Sheets transport. The
default provider reports `not_configured` when the path is absent and fails
closed for unreadable, malformed, missing-key, or failed-authentication cases.
Errors are sanitized and never include credential contents, private keys, or
tokens. Tests inject the file reader and auth-client factory, so they do not
read real credentials or call Google.

### Google Cloud and spreadsheet setup

The deployment owner must still select or create the approved Google Cloud
project, enable the Google Sheets API, create the service account, and share
each target spreadsheet with the service-account email using only the access
needed for the read-only workflow. This repository does not verify that any
project, API, service account, permission, or deployment secret exists.

For local setup, place a test-only service-account JSON file outside the
repository, set `GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_FILE` in an ignored local
environment file, and perform only an explicitly approved read-only connection
test. Never commit the file or paste its contents into source code,
documentation, logs, API responses, or frontend configuration.

### Rotation, revocation, and troubleshooting

To rotate credentials, provision a replacement through the deployment secret
process, run the mocked and separately approved read-only checks, switch the
file reference, and revoke the old key. To revoke access, disable or delete
the old service-account key and/or remove the service account from the target
spreadsheet according to the operator procedure.

If the variable is absent, readiness reports credentials as not configured. If
the file is inaccessible or malformed, readiness remains blocked with a
sanitized authentication/configuration result. Permission, spreadsheet, tab,
rate-limit, and transient failures remain classified by the existing Sheets
transport. These diagnostics do not prove index safety or authorize import.

Live Google connectivity has not been verified. No real credential, Google API
request, import, scheduler activation, database mutation, or index operation is
part of this phase.

## Phase 8 read-only connection verification

The existing protected `POST /api/v1/integrations/:id/test-connection` route
is the connection diagnostic; no duplicate endpoint was added. It uses the
same service-account-backed `GoogleSheetsClient` and `assessSyncReadiness` path
as the readiness endpoint. The diagnostic reads only the configured header
range needed to validate the spreadsheet, tab, headers, and mapped columns.

It does not call the ingestion controller, import business rows, advance a
cursor, modify an integration, or start manual/scheduled synchronization. It
may record the existing `connection.tested` diagnostic audit event; an audit
write failure is returned as an explicit `auditWarning` without changing the
readiness result. The route remains protected by the existing admin session and
CSRF middleware.

Sanitized outcomes include `not_configured`, `blocked`, `permission_denied`,
`not_found`, `rate_limited`, `transient_failure`, and
`invalid_configuration`. Credential contents, access tokens, private keys, and
raw provider error payloads are not returned. A successful diagnostic only
confirms the read-only configuration check; it does not bypass the external-ID
index gate or authorize import.

Automated verification uses injected credential readers, auth factories, and
Sheets clients. It covers missing/unreadable/malformed credential files,
missing required service-account fields, read-only scope selection,
sanitized authentication failures, missing spreadsheet configuration, and the
HTTP connection-test path without a sync/import call. No real credentials or
Google network request are used.

An authorized operator may prepare a later live test only after separately
approving the Google API request, confirming spreadsheet sharing with the
service-account email, and confirming that the target is non-production test
data. That approval must remain separate from import, scheduler, and index
rollout approval. Live connectivity remains unverified in this repository.
