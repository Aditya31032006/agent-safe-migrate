import type { Rule, ParsedStatement, RuleViolation, RuleContext } from './types.js';
import { getStmtType, getStmtNode, sqlMatches } from './types.js';

type RelationName = {
  catalogname?: string;
  schemaname?: string;
  relname?: string;
};

function relationKey(relation: RelationName | undefined): string | undefined {
  if (!relation?.relname) return undefined;
  return JSON.stringify([relation.catalogname, relation.schemaname, relation.relname]);
}

/**
 * MG001: CREATE INDEX without CONCURRENTLY
 *
 * CREATE INDEX acquires a SHARE lock, blocking writes for the entire
 * index build. On large tables this can block INSERT/UPDATE/DELETE
 * for minutes or hours. CONCURRENTLY builds the index without holding
 * a long-duration lock.
 */
export const createIndexNotConcurrent: Rule = {
  id: 'MG001',
  name: 'create-index-not-concurrent',
  severity: 'error',
  description: 'CREATE INDEX without CONCURRENTLY locks the table for writes during index build',

  check(statements: ParsedStatement[], _context: RuleContext): RuleViolation[] {
    const violations: RuleViolation[] = [];
    const newTables = new Set<string>();

    for (const stmt of statements) {
      const type = getStmtType(stmt.ast);
      const node = getStmtNode(stmt.ast);

      if (type === 'CreateStmt') {
        const target = relationKey(node?.relation);
        if (target && !node.if_not_exists) newTables.add(target);
        continue;
      }

      let isViolation = false;

      if (type === 'IndexStmt') {
        const target = relationKey(node?.relation);
        isViolation = Boolean(node && !node.concurrent && (!target || !newTables.has(target)));
      } else {
        // Other statements may change relation resolution or end the current transaction.
        newTables.clear();
      }

      if (!stmt.ast) {
        // Regex fallback
        const pattern = /CREATE\s+INDEX\b(?!\s+CONCURRENTLY)/i;
        const uniquePattern = /CREATE\s+UNIQUE\s+INDEX\b(?!\s+CONCURRENTLY)/i;
        if (
          (sqlMatches(stmt.raw, pattern) || sqlMatches(stmt.raw, uniquePattern)) &&
          !sqlMatches(stmt.raw, /CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/i)
        ) {
          isViolation = true;
        }
      }

      if (isViolation) {
        violations.push({
          ruleId: 'MG001',
          ruleName: 'create-index-not-concurrent',
          severity: 'error',
          message:
            'CREATE INDEX without CONCURRENTLY acquires a SHARE lock on the table, ' +
            'blocking all INSERT, UPDATE, and DELETE operations for the entire duration ' +
            'of the index build. On a table with millions of rows, this can block writes ' +
            'for minutes or hours.',
          line: stmt.line,
          sql: stmt.raw,
          suggestion:
            'Use CREATE INDEX CONCURRENTLY instead.\n' +
            'Note: CONCURRENTLY cannot run inside a transaction block, so each index must ' +
            'be created in its own migration or with explicit transaction control.',
        });
      }
    }

    return violations;
  },
};
