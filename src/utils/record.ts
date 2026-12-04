export const readMappedRecordValue = (
  record: Record<string, unknown> | null | undefined,
  configuredColumn: string,
): unknown => {
  if (!record) return undefined;
  if (Object.prototype.hasOwnProperty.call(record, configuredColumn)) return record[configuredColumn];

  const normalizedColumn = configuredColumn.trim().toLowerCase();
  const matchingColumn = Object.keys(record).find((key) => key.trim().toLowerCase() === normalizedColumn);
  return matchingColumn === undefined ? undefined : record[matchingColumn];
};