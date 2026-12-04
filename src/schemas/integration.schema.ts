import { z } from "zod";

export const LeadSourceSchema = z.enum(["website", "google_sheets"]);

export const AssignmentTypeSchema = z.enum(["configured", "unassigned"]);

export const SyncPolicySchema = z.enum(["newrows"]);

// Supported lead fields that can be mapped from a source sheet.
export const LeadFieldSchema = z.enum([
  "name",
  "email",
  "phone",
  "company",
  "address",
  "message",
  "source",
  "external_record_id",
]);

export type LeadField = z.infer<typeof LeadFieldSchema>;

// A single column -> lead field mapping.
export const FieldMappingSchema = z.object({
  sheetColumn: z.string().trim().min(1, "Sheet column name is required").max(200, "Sheet column name is too long"),
  leadField: LeadFieldSchema,
});

export type FieldMapping = z.infer<typeof FieldMappingSchema>;

const FieldMappingsSchema = z
  .array(FieldMappingSchema)
  .min(1, "At least one field mapping is required")
  .max(50, "Too many field mappings")
  .superRefine((mappings, context) => {
    const sourceColumns = new Map<string, number>();
    const destinationFields = new Map<string, number>();

    mappings.forEach((mapping, index) => {
      const sourceColumn = mapping.sheetColumn.toLowerCase();
      const previousSourceIndex = sourceColumns.get(sourceColumn);
      if (previousSourceIndex !== undefined) {
        context.addIssue({
          code: "custom",
          path: [index, "sheetColumn"],
          message: `Sheet column duplicates mapping at index ${previousSourceIndex}`,
        });
      } else {
        sourceColumns.set(sourceColumn, index);
      }

      const previousDestinationIndex = destinationFields.get(mapping.leadField);
      if (previousDestinationIndex !== undefined) {
        context.addIssue({
          code: "custom",
          path: [index, "leadField"],
          message: `Lead field duplicates mapping at index ${previousDestinationIndex}`,
        });
      } else {
        destinationFields.set(mapping.leadField, index);
      }
    });
  });

// Assignment configuration (metadata only until a real CRM destination exists).
export const AssignmentConfigSchema = z
  .object({
    type: AssignmentTypeSchema,
    // Required when type === "configured". A descriptive rule, not an external employee ID.
    rule: z.string().default(""),
  })
  .refine(
    (data) => {
      if (data.type === "configured") {
        return Boolean(data.rule && data.rule.trim().length > 0);
      }
      return true;
    },
    { message: "Assignment rule is required for configured assignments" }
  );

export type AssignmentConfig = z.infer<typeof AssignmentConfigSchema>;

// Sync policy configuration.
export const SyncPolicyConfigSchema = z.object({
  policy: SyncPolicySchema,
  // Polling interval in minutes. Bounded to prevent abusive polling.
  pollingIntervalMinutes: z
    .number()
    .int()
    .min(5, "Polling interval must be at least 5 minutes")
    .max(1440, "Polling interval must not exceed 1440 minutes (24 hours)")
    .default(5),
});

const OptionalGoogleConfigSchema = {
  spreadsheetId: z.string().trim().min(1).max(200).optional(),
  dataRange: z.string().trim().min(1).max(200).optional(),
  googleCredentialRef: z.string().trim().min(1).max(200).optional(),
};

export type SyncPolicyConfig = z.infer<typeof SyncPolicyConfigSchema>;

// Create integration request body.
export const CreateIntegrationSchema = z.object({
  name: z.string().min(1, "Integration name is required").max(200, "Name too long"),
  description: z.string().max(1000, "Description too long").optional().default(""),
  leadSource: LeadSourceSchema,
  sheetName: z.string().min(1, "Sheet/tab name is required").max(200),
  ...OptionalGoogleConfigSchema,
  headerRow: z.number().int().min(1, "Header row must be at least 1").default(1),
  fieldMappings: FieldMappingsSchema,
  assignment: AssignmentConfigSchema,
  syncPolicy: SyncPolicyConfigSchema,
});

export type CreateIntegrationInput = z.infer<typeof CreateIntegrationSchema>;

// Update integration request body (partial, excludes sensitive/immutable fields).
export const UpdateIntegrationSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  sheetName: z.string().min(1).max(200).optional(),
  ...OptionalGoogleConfigSchema,
  headerRow: z.number().int().min(1).optional(),
  fieldMappings: FieldMappingsSchema.optional(),
  assignment: AssignmentConfigSchema.optional(),
  syncPolicy: SyncPolicyConfigSchema.optional(),
  status: z.enum(["draft", "active", "paused", "archived"]).optional(),
});

export type UpdateIntegrationInput = z.infer<typeof UpdateIntegrationSchema>;

// Query parameters for listing integrations.
export const ListIntegrationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  status: z.enum(["draft", "active", "paused", "archived"]).optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "name", "lastSyncAt"]).default("updatedAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export type ListIntegrationsQuery = z.infer<typeof ListIntegrationsQuerySchema>;

export const ListIntegrationRowsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().min(1).max(100).optional(),
  integrationId: z.string().trim().min(1).max(100).optional(),
});

export type ListIntegrationRowsQuery = z.infer<typeof ListIntegrationRowsQuerySchema>;

// Query parameters for listing sync runs.
export const ListSyncRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  integrationId: z.string().optional(),
  status: z.enum(["success", "partial", "failed", "skipped"]).optional(),
});

export type ListSyncRunsQuery = z.infer<typeof ListSyncRunsQuerySchema>;

// Query parameters for listing audit events.
export const ListAuditEventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  integrationId: z.string().optional(),
  eventType: z.string().optional(),
});

export type ListAuditEventsQuery = z.infer<typeof ListAuditEventsQuerySchema>;
