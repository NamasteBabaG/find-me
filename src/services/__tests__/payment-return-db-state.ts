import type { PrismaClient } from "@prisma/client";

export type DbRow = Record<string, unknown>;
export type DatabaseState = Record<string, DbRow[]> & { AuditLog: DbRow[]; Order: DbRow[] };

const encodeRow = (row: DbRow) => JSON.stringify(row, (_key, value: unknown) =>
  typeof value === "bigint" ? { bigint: value.toString() } : value);
const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

export async function readDatabaseRows(db: PrismaClient, schema: string, tables: readonly string[]): Promise<DatabaseState> {
  const entries = await Promise.all(tables.map(async name => {
    const rows = await db.$queryRawUnsafe<DbRow[]>(`SELECT * FROM ${quote(schema)}.${quote(name)}`);
    return [name, rows.sort((a, b) => encodeRow(a).localeCompare(encodeRow(b)))] as const;
  }));
  const tablesByName = Object.fromEntries(entries);
  const { AuditLog, Order } = tablesByName;
  if (!AuditLog || !Order) throw new Error("The parity database is missing its payment tables");
  return { ...tablesByName, AuditLog, Order };
}

/** Independent runs have different clocks. Keep every column, preserving whether a timestamp is absent. */
const varyingDates: Partial<Record<string, readonly string[]>> = {
  User: ["createdAt"],
  Asset: ["createdAt"],
  ChildProfile: ["createdAt"],
  FamilyChild: ["createdAt"],
  Game: ["createdAt", "updatedAt", "paidAt"],
  Order: ["createdAt", "paidAt", "refundedAt"],
  PaymentEvent: ["receivedAt"],
  AuditLog: ["createdAt"],
};

function normalizeAuditClock(row: DbRow) {
  const { metaJson } = row;
  if (typeof metaJson !== "string") return;
  if (row.action === "payment:manual-refund") {
    const receipt = JSON.parse(metaJson);
    if (typeof receipt.attemptAt === "string") receipt.attemptAt = "<timestamp>";
    if (typeof receipt.attempt?.attemptAt === "string") receipt.attempt.attemptAt = "<timestamp>";
    if (typeof receipt.priorReceipt === "string") {
      const prior = JSON.parse(receipt.priorReceipt);
      if (typeof prior.attemptAt === "string") prior.attemptAt = "<timestamp>";
      receipt.priorReceipt = JSON.stringify(prior);
    }
    row.metaJson = JSON.stringify(receipt);
  }
  if (row.action === "local-patch:ceiling-refund") {
    const receipt = JSON.parse(metaJson);
    if (typeof receipt.attemptStartedAt === "number" && receipt.attemptStartedAt > 0) receipt.attemptStartedAt = "<timestamp>";
    if (typeof receipt.decidedAt === "number") receipt.decidedAt = "<timestamp>";
    row.metaJson = JSON.stringify(receipt);
  }
}

export function canonicalDatabase(state: DatabaseState) {
  return Object.fromEntries(Object.entries(state).map(([table, rows]) => [table, rows.map(row => {
    const normalized = { ...row };
    for (const column of varyingDates[table] ?? []) {
      if (normalized[column] instanceof Date) normalized[column] = "<timestamp>";
    }
    if (table === "AuditLog") normalizeAuditClock(normalized);
    // Keep one line per row and every cell, including JSON and nulls.
    return encodeRow(normalized);
  }).sort()]));
}
