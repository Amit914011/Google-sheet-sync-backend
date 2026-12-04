import fs from "node:fs";
import { JWT } from "google-auth-library";

export type GoogleSheetsValues = { values: string[][]; range?: string };

export const GOOGLE_SHEETS_READONLY_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

export interface GoogleCredentialProvider {
  isConfigured(): boolean;
  getAccessToken(reference?: string): Promise<string>;
}

export interface GoogleSheetsTransport {
  getValues(spreadsheetId: string, range: string, accessToken: string, signal: AbortSignal): Promise<GoogleSheetsValues>;
}

export interface GoogleSheetsClient {
  isConfigured(): boolean;
  readValues(input: { spreadsheetId: string; range: string; credentialRef?: string }): Promise<GoogleSheetsValues>;
}

export class GoogleCredentialsNotConfiguredError extends Error {
  code = "GOOGLE_CREDENTIALS_NOT_CONFIGURED";
  constructor() { super("A Google credential provider is not configured"); }
}

export class GoogleCredentialsInvalidError extends Error {
  code = "GOOGLE_CREDENTIALS_INVALID";
  constructor() { super("Google service-account credentials are invalid"); }
}

export type GoogleFailureKind = "authentication" | "permission" | "not_found" | "rate_limited" | "transient" | "invalid_response";

export class GoogleSheetsRequestError extends Error {
  constructor(public readonly kind: GoogleFailureKind, message: string) { super(message); }
}

export class DefaultCredentialProvider implements GoogleCredentialProvider {
  isConfigured(): boolean { return false; }
  async getAccessToken(): Promise<string> { throw new GoogleCredentialsNotConfiguredError(); }
}

type ServiceAccountCredentials = { client_email: string; private_key: string };
type GoogleAuthClient = { getAccessToken(): Promise<string | null> };
type GoogleAuthClientFactory = (credentials: ServiceAccountCredentials) => GoogleAuthClient;
type CredentialFileReader = (path: string) => string;

const defaultAuthClientFactory: GoogleAuthClientFactory = (credentials) => {
  const client = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: [GOOGLE_SHEETS_READONLY_SCOPE],
  });
  return {
    getAccessToken: async () => (await client.getAccessToken()).token ?? null,
  };
};

const isServiceAccountCredentials = (value: unknown): value is ServiceAccountCredentials => {
  if (!value || typeof value !== "object") return false;
  const credentials = value as Record<string, unknown>;
  return typeof credentials.client_email === "string"
    && credentials.client_email.trim().length > 0
    && typeof credentials.private_key === "string"
    && credentials.private_key.includes("BEGIN PRIVATE KEY")
    && credentials.private_key.includes("END PRIVATE KEY");
};

export class ServiceAccountCredentialProvider implements GoogleCredentialProvider {
  private readonly credentials: ServiceAccountCredentials | null;
  private readonly configurationError: Error | null;
  private authClient: GoogleAuthClient | null = null;

  constructor(
    credentialFile: string | undefined,
    private readonly authFactory: GoogleAuthClientFactory = defaultAuthClientFactory,
    private readonly readFile: CredentialFileReader = (path) => fs.readFileSync(path, "utf8"),
    credentialJson?: string,
  ) {
    const jsonConfigured = typeof credentialJson === "string" && credentialJson.trim().length > 0;
    if (!jsonConfigured && !credentialFile) {
      this.credentials = null;
      this.configurationError = new GoogleCredentialsNotConfiguredError();
      return;
    }

    try {
      const parsed: unknown = jsonConfigured ? JSON.parse(credentialJson) : JSON.parse(this.readFile(credentialFile as string));
      if (!isServiceAccountCredentials(parsed)) throw new GoogleCredentialsInvalidError();
      this.credentials = parsed;
      this.configurationError = null;
    } catch (error) {
      this.credentials = null;
      this.configurationError = error instanceof GoogleCredentialsInvalidError
        ? error
        : new GoogleCredentialsInvalidError();
    }
  }

  isConfigured(): boolean { return this.configurationError === null; }

  async getAccessToken(): Promise<string> {
    if (this.configurationError instanceof GoogleCredentialsNotConfiguredError) throw this.configurationError;
    if (this.configurationError) throw this.configurationError;
    if (!this.credentials) throw new GoogleCredentialsInvalidError();

    try {
      this.authClient ??= this.authFactory(this.credentials);
      const token = await this.authClient.getAccessToken();
      if (!token) throw new GoogleCredentialsInvalidError();
      return token;
    } catch (error) {
      if (error instanceof GoogleCredentialsInvalidError) throw error;
      throw new GoogleSheetsRequestError("authentication", "Google service-account authentication failed");
    }
  }
}

export class FetchGoogleSheetsTransport implements GoogleSheetsTransport {
  async getValues(spreadsheetId: string, range: string, accessToken: string, signal: AbortSignal): Promise<GoogleSheetsValues> {
    const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal });
    if (!response.ok) {
      const kind: GoogleFailureKind = response.status === 401 ? "authentication"
        : response.status === 403 ? "permission"
          : response.status === 404 ? "not_found"
            : response.status === 429 ? "rate_limited"
              : response.status >= 500 ? "transient" : "invalid_response";
      throw new GoogleSheetsRequestError(kind, `Google Sheets request failed with status ${response.status}`);
    }
    const body = await response.json() as { range?: unknown; values?: unknown };
    if (!Array.isArray(body.values) || !body.values.every((row) => Array.isArray(row))) throw new GoogleSheetsRequestError("invalid_response", "Google Sheets returned an invalid values payload");
    return { values: body.values as string[][], ...(typeof body.range === "string" ? { range: body.range } : {}) };
  }
}

export class RetryingGoogleSheetsClient implements GoogleSheetsClient {
  constructor(
    private readonly credentials: GoogleCredentialProvider,
    private readonly transport: GoogleSheetsTransport,
    private readonly maxAttempts = 3,
  ) {}

  isConfigured(): boolean { return this.credentials.isConfigured(); }

  async readValues(input: { spreadsheetId: string; range: string; credentialRef?: string }): Promise<GoogleSheetsValues> {
    const token = await this.credentials.getAccessToken(input.credentialRef);
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        return await this.transport.getValues(input.spreadsheetId, input.range, token, controller.signal);
      } catch (error) {
        lastError = error;
        if (attempt < this.maxAttempts) await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
      } finally { clearTimeout(timer); }
    }
    throw lastError instanceof Error ? lastError : new Error("Google Sheets request failed");
  }
}

export const defaultGoogleSheetsClient: GoogleSheetsClient = new RetryingGoogleSheetsClient(
  new ServiceAccountCredentialProvider(
    process.env.GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_FILE,
    undefined,
    undefined,
    process.env.GOOGLE_SERVICE_ACCOUNT_CREDENTIALS_JSON,
  ),
  new FetchGoogleSheetsTransport(),
);

export type SheetRecord = { rowNumber: number; record: Record<string, unknown> };

export const getRangeStartRow = (range: string | undefined): number => {
  if (!range) return 1;
  const a1Range = range.slice(range.lastIndexOf("!") + 1).trim();
  const match = /^\$?[A-Z]+\$?(\d+)/i.exec(a1Range);
  return match ? Number(match[1]) : 1;
};

export const validateMappedColumns = (values: string[][], headerRow: number, mappings: Array<{ sheetColumn: string }>, rangeStartRow = 1): void => {
  const headerIndex = headerRow - rangeStartRow + 1;
  if (headerIndex < 1) throw new Error("Configured header row is outside the returned Google Sheets range");
  const headers = new Set((values[headerIndex - 1] ?? []).map((header) => String(header ?? "").trim().toLowerCase()));
  const missing = mappings.filter((mapping) => !headers.has(mapping.sheetColumn.trim().toLowerCase())).map((mapping) => mapping.sheetColumn);
  if (missing.length) throw new Error(`Configured sheet columns are missing: ${missing.join(", ")}`);
};

export const valuesToRecords = (values: string[][], headerRow: number, rangeStartRow = 1): SheetRecord[] => {
  const headerIndex = headerRow - rangeStartRow + 1;
  if (headerIndex < 1) throw new Error("Configured header row is outside the returned Google Sheets range");
  const headers = values[headerIndex - 1]?.map((header) => String(header ?? "").trim()) ?? [];
  if (!headers.length || headers.some((header) => !header)) throw new Error("Sheet header row is missing a column name");
  if (new Set(headers.map((header) => header.toLowerCase())).size !== headers.length) throw new Error("Sheet header row contains duplicate columns");
  return values.slice(headerIndex).flatMap((row, index) => {
    if (row.every((value) => String(value ?? "").trim() === "")) return [];
    const record: Record<string, unknown> = {};
    headers.forEach((header, columnIndex) => { record[header] = row[columnIndex] ?? null; });
    return [{ rowNumber: headerRow + index + 1, record }];
  });
};
