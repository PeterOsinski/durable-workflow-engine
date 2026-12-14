/**
 * Package-boundary guard.
 *
 * The engine is extracted from its original host specifically so that it cannot
 * depend on it. Interfaces alone do not guarantee that — this test does. It fails
 * the build the moment anything in `src/` reaches outside the package, so a
 * future `llmCallContext`-style leak becomes a red test instead of a slow drift.
 *
 * Allowed external imports: Node builtins, `pg`, `zod`. Everything else must be
 * injected through `src/contracts.ts`.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';

const PKG_ROOT = resolve(__dirname, '..');
const SRC_ROOT = join(PKG_ROOT, 'src');

/** The engine's entire permitted runtime dependency surface. */
const ALLOWED_EXTERNALS = new Set([
    'pg',
    'zod',
]);

/** Node builtins (with or without the `node:` prefix). */
const NODE_BUILTINS = new Set([
    'async_hooks', 'crypto', 'fs', 'fs/promises', 'http', 'path', 'stream', 'util', 'events',
    'node:async_hooks', 'node:crypto', 'node:fs', 'node:fs/promises', 'node:http', 'node:path',
    'node:stream', 'node:util', 'node:events',
]);

function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (full.endsWith('.ts')) out.push(full);
    }
    return out;
}

// Matches real import forms only. The previous regex also matched the bare word
// `from` in ordinary code (e.g. `const from = url.searchParams.get('from')`),
// which produced false positives once the console server lived in src/.
const IMPORT_RE = /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

describe('package boundary', () => {
    const files = walk(SRC_ROOT).filter(f => !f.endsWith('.test.ts') && !f.endsWith('workflow.test-utils.ts') && f !== join(SRC_ROOT, 'testing.ts'));

    it('imports nothing from outside the package except node builtins, pg and zod', () => {
        const violations: string[] = [];

        for (const file of files) {
            const source = readFileSync(file, 'utf8');
            let match: RegExpExecArray | null;
            IMPORT_RE.lastIndex = 0;

            while ((match = IMPORT_RE.exec(source))) {
                const spec = match[1] ?? match[2];

                // Relative import — must stay inside the package.
                if (spec.startsWith('.')) {
                    const target = resolve(dirname(file), spec).replace(/\.(ts|js)$/, '');
                    if (relative(SRC_ROOT, target).startsWith('..')) {
                        violations.push(`${relative(PKG_ROOT, file)} -> ${spec} (escapes src/)`);
                    }
                    continue;
                }

                // Path-aliased import (`@/...`) is a host-application convention; it has no meaning here.
                if (spec.startsWith('@/')) {
                    violations.push(`${relative(PKG_ROOT, file)} -> ${spec} (host path alias)`);
                    continue;
                }

                // Bare specifier: node builtin, allowed dependency, or violation.
                if (NODE_BUILTINS.has(spec)) continue;
                const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
                if (ALLOWED_EXTERNALS.has(pkg)) continue;

                violations.push(`${relative(PKG_ROOT, file)} -> ${spec}`);
            }
        }

        expect(violations, `files that reach outside the package:\n  ${violations.join('\n  ')}`).toEqual([]);
    });

    it('does not import its own public entry point from inside src', () => {
        const violations = files.filter(file => {
            const source = readFileSync(file, 'utf8');
            return source.includes("from 'durable-workflow-engine");
        }).map(f => relative(PKG_ROOT, f));

        expect(violations).toEqual([]);
    });

    it('never pulls a test runner into shipped code', () => {
        const violations = files.filter(file => {
            const source = readFileSync(file, 'utf8');
            return /from\s+['"]vitest['"]/.test(source);
        }).map(f => relative(PKG_ROOT, f));

        expect(violations, 'shipped modules must not depend on vitest').toEqual([]);
    });
});
