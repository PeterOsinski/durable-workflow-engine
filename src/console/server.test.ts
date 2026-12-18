import { describe, it, expect } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import { createConsoleHandler } from './server';

/** Minimal request carrying an optional JSON body. */
function makeReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    return Object.assign(stream, { method, url, headers }) as unknown as IncomingMessage;
}

function makeRes() {
    const res = {
        statusCode: 0,
        headers: {} as Record<string, string>,
        body: '',
        headersSent: false,
        writeHead(code: number, h?: Record<string, string>) { this.statusCode = code; this.headers = h ?? {}; return this; },
        end(b?: string) { this.body = b ?? ''; },
    };
    return res as unknown as ServerResponse & { statusCode: number; body: string };
}

interface QueryCall { text: string; params?: unknown[] }

/** Fake pool answering the two queries the pending endpoints issue. */
function makePool(byName: Record<string, number>) {
    const calls: QueryCall[] = [];
    const current = { ...byName };
    const pool = {
        calls,
        current,
        query: async (text: string, params?: unknown[]) => {
            calls.push({ text, params });
            if (/group by name/i.test(text) && /status = 'pending'/i.test(text)) {
                return { rows: Object.entries(current).map(([name, c]) => ({ name, c })) };
            }
            if (/delete from workflow_instances/i.test(text)) {
                const name = params?.[0] as string | undefined;
                const victims = name ? [name] : Object.keys(current);
                const deleted = victims.reduce((n, k) => n + (current[k] ?? 0), 0);
                for (const k of victims) delete current[k];
                return { rows: [{ c: deleted }] };
            }
            throw new Error(`unexpected query: ${text}`);
        },
    };
    return pool;
}

describe('console pending endpoints', () => {
    it('GET /api/pending returns totals and per-name counts', async () => {
        const pool = makePool({ 'demo:job': 2, 'demo:batch': 1 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false });
        const res = makeRes();

        const handled = await handler(makeReq('GET', '/api/pending'), res);

        expect(handled).toBe(true);
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
            count: 3,
            total: 3,
            byName: { 'demo:job': 2, 'demo:batch': 1 },
        });
    });

    it('POST /api/pending/purge with a name deletes only that name and scopes the query', async () => {
        const pool = makePool({ 'demo:job': 2, 'demo:batch': 1 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false });
        const res = makeRes();

        await handler(makeReq('POST', '/api/pending/purge', { name: 'demo:job' }), res);

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({
            deletedCount: 2,
            count: 1,
            byName: { 'demo:batch': 1 },
        });
        const purgeCall = pool.calls.find(c => /delete from workflow_instances/i.test(c.text));
        expect(purgeCall?.params).toEqual(['demo:job']);
    });

    it('POST /api/pending/purge without a name purges all pending runs', async () => {
        const pool = makePool({ 'demo:job': 2, 'demo:batch': 1 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false });
        const res = makeRes();

        await handler(makeReq('POST', '/api/pending/purge', {}), res);

        expect(JSON.parse(res.body)).toEqual({ deletedCount: 3, count: 0, byName: {} });
        const purgeCall = pool.calls.find(c => /delete from workflow_instances/i.test(c.text));
        expect(purgeCall?.params).toEqual([]);
    });

    it('POST /api/pending/purge passes olderThan through as an ISO instant', async () => {
        const pool = makePool({ 'demo:job': 2 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false });
        const res = makeRes();

        await handler(makeReq('POST', '/api/pending/purge', { name: 'demo:job', olderThan: '2026-01-01T00:00:00.000Z' }), res);

        const purgeCall = pool.calls.find(c => /delete from workflow_instances/i.test(c.text));
        expect(purgeCall?.text).toContain('created_at < $2');
        expect(purgeCall?.params).toEqual(['demo:job', '2026-01-01T00:00:00.000Z']);
    });

    it('rejects an unparseable olderThan', async () => {
        const pool = makePool({ 'demo:job': 2 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false });
        const res = makeRes();

        await handler(makeReq('POST', '/api/pending/purge', { olderThan: 'not-a-date' }), res);

        expect(res.statusCode).toBe(400);
        expect(pool.calls.some(c => /delete from workflow_instances/i.test(c.text))).toBe(false);
    });

    it('requires a bearer token when a password is configured', async () => {
        const pool = makePool({ 'demo:job': 2 });
        const handler = createConsoleHandler({ pool: pool as unknown as pg.Pool, uiDir: false, password: 'secret' });

        const unauth = makeRes();
        await handler(makeReq('GET', '/api/pending'), unauth);
        expect(unauth.statusCode).toBe(401);

        const badLogin = makeRes();
        await handler(makeReq('POST', '/api/login', { password: 'wrong' }), badLogin);
        expect(badLogin.statusCode).toBe(401);

        const login = makeRes();
        await handler(makeReq('POST', '/api/login', { password: 'secret' }), login);
        expect(login.statusCode).toBe(200);
        const { token } = JSON.parse(login.body) as { token: string };
        expect(typeof token).toBe('string');

        const authed = makeRes();
        await handler(makeReq('GET', '/api/pending', undefined, { authorization: `Bearer ${token}` }), authed);
        expect(authed.statusCode).toBe(200);
        expect(JSON.parse(authed.body).count).toBe(2);

        const purge = makeRes();
        await handler(
            makeReq('POST', '/api/pending/purge', { name: 'demo:job' }, { authorization: `Bearer ${token}` }),
            purge,
        );
        expect(purge.statusCode).toBe(200);
    });
});
