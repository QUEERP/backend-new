import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SQL_PATH = path.resolve(__dirname, '../../prisma/assistant_tables.sql');

const EXPECTED_TABLES = [
  'assistant_sessions',
  'assistant_conversations',
  'assistant_messages',
  'assistant_tool_calls',
  'assistant_access',
  'assistant_access_audit',
];

describe('prisma/assistant_tables.sql safety scan', () => {
  it('contains only CREATE TABLE / CREATE INDEX / CREATE TYPE / constraints for assistant_* tables', () => {
    expect(fs.existsSync(SQL_PATH)).toBe(true);
    const rawSql = fs.readFileSync(SQL_PATH, 'utf8');
    const statements = rawSql
      .split(/;\s*\r?\n/)
      .map((s) =>
        s
          .split(/\r?\n/)
          .filter((line) => !line.trim().startsWith('--'))
          .join('\n')
          .trim(),
      )
      .filter(Boolean);

    expect(statements.length).toBeGreaterThan(0);

    for (const stmt of statements) {
      // Never allow destructive DDL or standalone DML statements
      expect(stmt).not.toMatch(/^\s*(DROP|TRUNCATE|DELETE|UPDATE|INSERT)\b/i);

      if (/^CREATE TABLE\b/i.test(stmt)) {
        const match = stmt.match(/^CREATE TABLE\s+(?:"?public"?\.)?"([^"]+)"/i);
        expect(match?.[1]).toMatch(/^assistant_/);
      } else if (/^CREATE (?:UNIQUE )?INDEX\b/i.test(stmt)) {
        const match = stmt.match(/\bON\s+(?:"?public"?\.)?"([^"]+)"/i);
        expect(match?.[1]).toMatch(/^assistant_/);
      } else if (/^ALTER TABLE\b/i.test(stmt)) {
        // Only foreign-key constraint additions between assistant_* tables are allowed
        const tableMatch = stmt.match(/^ALTER TABLE\s+(?:"?public"?\.)?"([^"]+)"/i);
        expect(tableMatch?.[1]).toMatch(/^assistant_/);
        expect(stmt).toMatch(/\bADD CONSTRAINT\b/i);
        expect(stmt).not.toMatch(
          /\b(ADD COLUMN|DROP COLUMN|ALTER COLUMN|DROP CONSTRAINT|DROP TABLE)\b/i,
        );
      } else if (/^CREATE TYPE\b/i.test(stmt)) {
        const typeMatch = stmt.match(/^CREATE TYPE\s+(?:"?public"?\.)?"([^"]+)"/i);
        expect(typeMatch?.[1]).toMatch(/^assistant_|^Assistant/i);
      } else {
        throw new Error(`Unexpected SQL statement type: ${stmt}`);
      }

      // Any foreign-key REFERENCES target must also be an assistant_* table
      const refMatches = [...stmt.matchAll(/\bREFERENCES\s+(?:"?public"?\.)?"([^"]+)"/gi)];
      for (const ref of refMatches) {
        expect(ref[1]).toMatch(/^assistant_/);
      }
    }

    for (const table of EXPECTED_TABLES) {
      expect(rawSql).toContain(`CREATE TABLE "${table}"`);
    }
  });
});
