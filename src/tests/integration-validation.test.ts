import { describe, it } from "node:test";
import assert from "node:assert";
import {
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
  ListIntegrationsQuerySchema,
  FieldMappingSchema,
  AssignmentConfigSchema,
  SyncPolicyConfigSchema,
  LeadFieldSchema,
} from "../schemas/integration.schema";

describe("integration validation", () => {
  const validInput = {
    name: "Test Integration",
    description: "A test integration",
    leadSource: "google_sheets" as const,
    sheetName: "Leads",
    headerRow: 1,
    fieldMappings: [
      { sheetColumn: "Name", leadField: "name" },
      { sheetColumn: "Email", leadField: "email" },
    ],
    assignment: { type: "unassigned" as const, rule: "" },
    syncPolicy: { policy: "newrows" as const, pollingIntervalMinutes: 5 },
  };

  it("accepts a valid create integration input", () => {
    const result = CreateIntegrationSchema.safeParse(validInput);
    assert.strictEqual(result.success, true);
    if (result.success) {
      assert.strictEqual(result.data.name, "Test Integration");
      assert.strictEqual(result.data.fieldMappings.length, 2);
    }
  });

  it("rejects missing name", () => {
    const result = CreateIntegrationSchema.safeParse({ ...validInput, name: "" });
    assert.strictEqual(result.success, false);
  });

  it("rejects missing field mappings", () => {
    const result = CreateIntegrationSchema.safeParse({
      ...validInput,
      fieldMappings: [],
    });
    assert.strictEqual(result.success, false);
  });

  it("rejects invalid lead field", () => {
    const result = CreateIntegrationSchema.safeParse({
      ...validInput,
      fieldMappings: [{ sheetColumn: "Name", leadField: "invalid_field" }],
    });
    assert.strictEqual(result.success, false);
  });

  it("rejects polling interval below 5 minutes", () => {
    const result = CreateIntegrationSchema.safeParse({
      ...validInput,
      syncPolicy: { policy: "newrows" as const, pollingIntervalMinutes: 1 },
    });
    assert.strictEqual(result.success, false);
  });

  it("rejects polling interval above 1440 minutes", () => {
    const result = CreateIntegrationSchema.safeParse({
      ...validInput,
      syncPolicy: { policy: "newrows" as const, pollingIntervalMinutes: 2000 },
    });
    assert.strictEqual(result.success, false);
  });

  it("accepts default polling interval of 5 minutes", () => {
    const result = CreateIntegrationSchema.safeParse({
      ...validInput,
      syncPolicy: { policy: "newrows" as const },
    });
    assert.strictEqual(result.success, true);
    if (result.success) {
      assert.strictEqual(result.data.syncPolicy.pollingIntervalMinutes, 5);
    }
  });

  it("validates lead field enum", () => {
    const result = LeadFieldSchema.safeParse("email");
    assert.strictEqual(result.success, true);
    assert.strictEqual(LeadFieldSchema.safeParse("address").success, true);
    const bad = LeadFieldSchema.safeParse("not_a_field");
    assert.strictEqual(bad.success, false);
  });

  it("rejects duplicate source columns and destination fields", () => {
    const duplicateSource = CreateIntegrationSchema.safeParse({
      ...validInput,
      fieldMappings: [
        { sheetColumn: "Name", leadField: "name" },
        { sheetColumn: "name", leadField: "email" },
      ],
    });
    const duplicateDestination = CreateIntegrationSchema.safeParse({
      ...validInput,
      fieldMappings: [
        { sheetColumn: "Name", leadField: "name" },
        { sheetColumn: "Email", leadField: "name" },
      ],
    });

    assert.strictEqual(duplicateSource.success, false);
    assert.strictEqual(duplicateDestination.success, false);
  });

  it("validates assignment config", () => {
    const good = AssignmentConfigSchema.safeParse({
      type: "configured",
      rule: "Assign to sales team",
    });
    assert.strictEqual(good.success, true);

    const bad = AssignmentConfigSchema.safeParse({
      type: "configured",
      rule: "",
    });
    assert.strictEqual(bad.success, false);

    const unassigned = AssignmentConfigSchema.safeParse({
      type: "unassigned",
      rule: "",
    });
    assert.strictEqual(unassigned.success, true);
  });

  it("validates list integrations query", () => {
    const result = ListIntegrationsQuerySchema.safeParse({
      page: 1,
      limit: 20,
      search: "test",
      status: "active",
      sortBy: "updatedAt",
      sortOrder: "desc",
    });
    assert.strictEqual(result.success, true);
  });

  it("validates partial update input", () => {
    const result = UpdateIntegrationSchema.safeParse({ name: "New Name" });
    assert.strictEqual(result.success, true);
  });
});
