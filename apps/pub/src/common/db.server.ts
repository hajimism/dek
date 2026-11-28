// What every table's writes share.

import { sql } from "void/db";

/** Now, as the tables keep times: ISO 8601 in UTC, to the millisecond. */
export const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/**
 * A row to insert, as the fields of a SELECT: an INSERT … SELECT then writes the row only where the
 * query built on these finds a row, so a child is never written for a parent that has gone. The
 * fields are in the order of the table's columns, every one of them, as an INSERT … SELECT takes
 * them.
 */
export function rowFields<Row extends Record<string, unknown>>(row: Row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, sql`${value}`.as(key)]),
  ) as { [Key in keyof Row]: ReturnType<ReturnType<typeof sql<Row[Key]>>["as"]> };
}
