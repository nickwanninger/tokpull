import initSqlJs from "sql.js/dist/sql-wasm-inline.js";
import { makeDataset } from "./aggregate";
import { UsageDb } from "./usage-db";

let sqlite: ReturnType<typeof initSqlJs> | undefined;

export async function openUsageDb(bytes: ArrayBuffer) {
  // This build includes the WASM and does not fetch a separate file.
  sqlite ??= initSqlJs();
  const { Database } = await sqlite;
  const db = new Database(new Uint8Array(bytes));
  try {
    return makeDataset(new UsageDb(db));
  } catch (error) {
    db.close();
    throw error;
  }
}
