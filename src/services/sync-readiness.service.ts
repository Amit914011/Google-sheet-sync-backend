import { IntegrationDocument } from "../models/Integration";
import { validateMappedColumns, valuesToRecords, getRangeStartRow, GoogleFailureKind, GoogleSheetsClient, GoogleCredentialsNotConfiguredError } from "./google-sheets.service";

export type ReadinessStatus = "ready" | "not_configured" | "blocked" | "permission_denied" | "not_found" | "rate_limited" | "transient_failure" | "invalid_configuration";

export type SyncReadiness = {
  status: ReadinessStatus;
  canSync: boolean;
  blockers: string[];
  diagnostics: { credentialConfigured: boolean; spreadsheetConfigured: boolean; headerUsable: boolean; mappedColumnsUsable: boolean; identityIndexStatus: "not_verified" | "not_required" };
};

const failureStatus = (kind: GoogleFailureKind): ReadinessStatus => ({
  authentication: "not_configured", permission: "permission_denied", not_found: "not_found", rate_limited: "rate_limited", transient: "transient_failure", invalid_response: "invalid_configuration",
}[kind] as ReadinessStatus);

export const assessSyncReadiness = async (integration: IntegrationDocument, sheets: GoogleSheetsClient): Promise<SyncReadiness> => {
  const blockers: string[] = [];
  const externalIdentity = (integration.fieldMappings ?? []).some((mapping) => mapping.leadField === "external_record_id");
  const diagnostics = {
    credentialConfigured: sheets.isConfigured(),
    spreadsheetConfigured: Boolean(integration.spreadsheetId),
    headerUsable: false,
    mappedColumnsUsable: false,
    identityIndexStatus: externalIdentity ? "not_verified" as const : "not_required" as const,
  };
  if (!diagnostics.credentialConfigured) blockers.push("Google credentials are not configured");
  if (integration.leadSource !== "google_sheets" || integration.status !== "active") blockers.push("Integration is not an active Google Sheets integration");
  if (!diagnostics.spreadsheetConfigured) blockers.push("Spreadsheet ID is not configured");
  if (externalIdentity) blockers.push("External identity index rollout is not verified; live import is blocked");
  if (blockers.length) return { status: diagnostics.credentialConfigured ? "blocked" : "not_configured", canSync: false, blockers, diagnostics };

  const range = `'${integration.sheetName.replace(/'/g, "''")}'!A${integration.headerRow}:ZZ${integration.headerRow}`;
  try {
    const response = await sheets.readValues({ spreadsheetId: integration.spreadsheetId!, range, credentialRef: integration.googleCredentialRef });
    const rangeStartRow = getRangeStartRow(response.range ?? range);
    validateMappedColumns(response.values, integration.headerRow, integration.fieldMappings ?? [], rangeStartRow);
    valuesToRecords(response.values, integration.headerRow, rangeStartRow);
    diagnostics.headerUsable = true;
    diagnostics.mappedColumnsUsable = true;
    return { status: "ready", canSync: true, blockers: [], diagnostics };
  } catch (error) {
    if (error instanceof GoogleCredentialsNotConfiguredError) return { status: "not_configured", canSync: false, blockers: ["Google credentials are not configured"], diagnostics };
    const kind = (error as { kind?: GoogleFailureKind }).kind;
    if (kind) return { status: failureStatus(kind), canSync: false, blockers: ["Google Sheets connection could not be verified"], diagnostics };
    return { status: "invalid_configuration", canSync: false, blockers: [error instanceof Error ? error.message.slice(0, 200) : "Sheet configuration could not be verified"], diagnostics };
  }
};
