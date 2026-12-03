import { z } from "zod";

const safeColumnName = (name: string) =>
  name.trim().length > 0 &&
  name.length <= 200 &&
  !name.includes(".") &&
  !name.startsWith("$") &&
  !["__proto__", "prototype", "constructor"].includes(name);

const rowValueSchema = z.union([z.string().max(10000), z.number().finite(), z.boolean(), z.null()]);

export const IngestRowSchema = z.object({
  integrationId: z.string().trim().min(1).max(100),
  sheetName: z.string().trim().min(1).max(200),
  rowNumber: z.number().int().positive(),
  record: z.record(z.string(), rowValueSchema)
    .refine((record) => Object.keys(record).length > 0, "Record must contain at least one field")
    .refine((record) => Object.keys(record).every(safeColumnName), "Record contains an unsupported column name"),
}).strict();

export type IngestRowInput = z.infer<typeof IngestRowSchema>;
