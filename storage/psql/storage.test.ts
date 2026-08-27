import { describe, beforeAll, afterAll, beforeEach, it, expect } from 'vitest';
import { Pool } from 'pg';
import { PsqlWorkflowStorage } from './storage';
import { createWorkflowStorageTests } from '../storage.test';
import { createWaitStateTests } from '../wait-state.test';
import { createOnceResultTests } from '../once-result.test';

describe('PsqlWorkflowStorage Implementation', () => {
    let pool: Pool;

    beforeAll(async () => {
        // Create database connection
        const connectionConfig: any = {
            host: process.env.POSTGRES_HOST || 'localhost',
            port: process.env.POSTGRES_PORT || 5432,
            database: 'workflow-unit-test',
            user: process.env.POSTGRES_USER || 'postgres',
            max: 5,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 2000,
        };

        // Only set password if it's defined
        if (process.env.POSTGRES_PASSWORD !== undefined && process.env.POSTGRES_PASSWORD !== '') {
            connectionConfig.password = process.env.POSTGRES_PASSWORD || 'root';
        } else {
            connectionConfig.password = 'root'
        }

        pool = new Pool(connectionConfig);

        // Test connection
        try {
            await pool.query('SELECT 1');
        } catch (error) {
            console.error('Failed to connect to PostgreSQL:', error);
            console.error('Make sure PostgreSQL is running on localhost:5432 with database "workflow-unit-test"');
            console.error('Set POSTGRES_USER and POSTGRES_PASSWORD environment variables if needed');
            throw new Error('PostgreSQL connection failed. Skipping PostgreSQL tests.');
        }

    }, 30000); // 30 second timeout for setup

    afterAll(async () => {
        if (pool) {
            await pool.end();
        }
    });

    beforeEach(async () => {
        // Clean up test data between tests and recreate tables to ensure schema is up to date
        try {
            await pool.query('DROP TABLE IF EXISTS step_once_results');
            await pool.query('DROP TABLE IF EXISTS wait_states');
            await pool.query('DROP TABLE IF EXISTS time_delays');
            await pool.query('DROP TABLE IF EXISTS workflow_group_members');
            await pool.query('DROP TABLE IF EXISTS workflow_groups');
            await pool.query('DROP TABLE IF EXISTS step_instances');
            await pool.query('DROP TABLE IF EXISTS workflow_instances');
        } catch (error) {
            // Ignore errors if tables don't exist
        }
    });

    // Run all interface tests against PostgreSQL implementation
    createWorkflowStorageTests(() => new PsqlWorkflowStorage(pool));


    describe('PsqlWorkflowStorage Wait State Tests', () => {
        createWaitStateTests(() => new PsqlWorkflowStorage(pool));
    });

    describe('PsqlWorkflowStorage Once Result Tests', () => {
        createOnceResultTests(() => new PsqlWorkflowStorage(pool));
    });

    describe('executeQuery method', () => {
        let storage: PsqlWorkflowStorage;
        let executeQuery: (queryText: string, params?: any[]) => Promise<any>;

        beforeEach(async () => {
            storage = new PsqlWorkflowStorage(pool);
            // Access private method via type assertion
            executeQuery = (storage as any).executeQuery.bind(storage);
            await storage.initialize();
        });

        it('should execute a simple SELECT query successfully', async () => {
            const result = await executeQuery('SELECT 1 as test_value');

            expect(result.rows).toHaveLength(1);
            expect(result.rows[0].test_value).toBe(1);
        });

        it('should execute parameterized queries', async () => {
            const result = await executeQuery('SELECT $1 as param_value, $2 as second_param', ['hello', 42]);

            expect(result.rows).toHaveLength(1);
            expect(result.rows[0].param_value).toBe('hello');
            expect(result.rows[0].second_param).toBe('42'); // PostgreSQL returns numbers as strings
        });

        it('should handle INSERT queries and return results', async () => {
            // Create a test table for this test
            await executeQuery(`
                CREATE TEMP TABLE test_execute_query (
                    id SERIAL PRIMARY KEY,
                    name TEXT NOT NULL
                )
            `);

            const insertResult = await executeQuery(
                'INSERT INTO test_execute_query (name) VALUES ($1) RETURNING id, name',
                ['test-name']
            );

            expect(insertResult.rows).toHaveLength(1);
            expect(insertResult.rows[0].name).toBe('test-name');
            expect(insertResult.rows[0].id).toBeDefined();
        });

        it('should handle UPDATE queries', async () => {
            // Create and populate test table
            await executeQuery(`
                CREATE TEMP TABLE test_update (
                    id SERIAL PRIMARY KEY,
                    value INTEGER DEFAULT 0
                )
            `);
            await executeQuery('INSERT INTO test_update (value) VALUES ($1)', [10]);

            const updateResult = await executeQuery(
                'UPDATE test_update SET value = $1 WHERE value = $2',
                [20, 10]
            );

            expect(updateResult.rowCount).toBe(1);

            // Verify the update worked
            const selectResult = await executeQuery('SELECT value FROM test_update LIMIT 1');
            expect(selectResult.rows[0].value).toBe(20);
        });

        it('should handle DELETE queries', async () => {
            // Create and populate test table
            await executeQuery(`
                CREATE TEMP TABLE test_delete (
                    id SERIAL PRIMARY KEY,
                    name TEXT
                )
            `);
            await executeQuery('INSERT INTO test_delete (name) VALUES ($1), ($2)', ['keep', 'delete']);

            const deleteResult = await executeQuery(
                'DELETE FROM test_delete WHERE name = $1',
                ['delete']
            );

            expect(deleteResult.rowCount).toBe(1);

            // Verify deletion worked
            const remainingResult = await executeQuery('SELECT COUNT(*) as count FROM test_delete');
            expect(parseInt(remainingResult.rows[0].count)).toBe(1);
        });

        it('should throw error for invalid SQL syntax', async () => {
            await expect(executeQuery('INVALID SQL SYNTAX')).rejects.toThrow();
        });

        it('should throw error for queries on non-existent tables', async () => {
            await expect(executeQuery('SELECT * FROM non_existent_table')).rejects.toThrow();
        });

        it('should handle empty result sets', async () => {
            // Use a valid UUID format but one that doesn't exist
            const nonExistentId = '00000000-0000-0000-0000-000000000000';
            const result = await executeQuery('SELECT * FROM workflow_instances WHERE id = $1', [nonExistentId]);

            expect(result.rows).toEqual([]);
            expect(result.rowCount).toBe(0);
        });
    });

    describe('executeTransaction method', () => {
        let storage: PsqlWorkflowStorage;
        let executeTransaction: <T>(callback: (client: any) => Promise<T>) => Promise<T>;

        beforeEach(async () => {
            storage = new PsqlWorkflowStorage(pool);
            // Access private method via type assertion
            executeTransaction = (storage as any).executeTransaction.bind(storage);
            await storage.initialize();
        });

        it('should execute successful transactions with COMMIT', async () => {
            const result = await executeTransaction(async (client) => {
                // Create a temporary table within the transaction
                await client.query(`
                    CREATE TEMP TABLE test_transaction (
                        id SERIAL PRIMARY KEY,
                        value TEXT
                    )
                `);

                // Insert data
                await client.query('INSERT INTO test_transaction (value) VALUES ($1)', ['test-value']);

                // Return a result
                return 'transaction-successful';
            });

            expect(result).toBe('transaction-successful');
        });

        it('should handle multiple operations within a transaction', async () => {
            const result = await executeTransaction(async (client) => {
                // Create table
                await client.query(`
                    CREATE TEMP TABLE test_multi_op (
                        id SERIAL PRIMARY KEY,
                        name TEXT,
                        count INTEGER DEFAULT 0
                    )
                `);

                // Insert multiple rows
                await client.query('INSERT INTO test_multi_op (name, count) VALUES ($1, $2)', ['first', 1]);
                await client.query('INSERT INTO test_multi_op (name, count) VALUES ($1, $2)', ['second', 2]);

                // Update one row
                await client.query('UPDATE test_multi_op SET count = count + 1 WHERE name = $1', ['first']);

                // Return count of rows
                const countResult = await client.query('SELECT COUNT(*) as total FROM test_multi_op');
                return parseInt(countResult.rows[0].total);
            });

            expect(result).toBe(2);
        });

        it('should rollback transaction on error', async () => {
            // First create a table outside transaction to verify rollback
            await pool.query(`
                CREATE TEMP TABLE test_rollback (
                    id SERIAL PRIMARY KEY,
                    value TEXT
                )
            `);

            // Attempt a transaction that will fail
            await expect(executeTransaction(async (client) => {
                // Insert data that should be rolled back
                await client.query('INSERT INTO test_rollback (value) VALUES ($1)', ['should-be-rolled-back']);

                // Force an error
                throw new Error('Intentional transaction failure');
            })).rejects.toThrow('Intentional transaction failure');

            // Verify the insert was rolled back
            const result = await pool.query('SELECT COUNT(*) as count FROM test_rollback');
            expect(parseInt(result.rows[0].count)).toBe(0);
        });

        it('should handle nested queries within transaction', async () => {
            const result = await executeTransaction(async (client) => {
                // Insert test data
                await client.query(`
                    CREATE TEMP TABLE test_nested (
                        id SERIAL PRIMARY KEY,
                        parent_id INTEGER,
                        name TEXT
                    )
                `);

                await client.query('INSERT INTO test_nested (name) VALUES ($1) RETURNING id', ['parent']);

                const parentResult = await client.query('SELECT id FROM test_nested WHERE name = $1', ['parent']);
                const parentId = parentResult.rows[0].id;

                // Insert child referencing parent
                await client.query('INSERT INTO test_nested (parent_id, name) VALUES ($1, $2)', [parentId, 'child']);

                // Return the relationship data
                const relationshipResult = await client.query(`
                    SELECT p.name as parent, c.name as child
                    FROM test_nested p
                    JOIN test_nested c ON c.parent_id = p.id
                `);

                return relationshipResult.rows[0];
            });

            expect(result.parent).toBe('parent');
            expect(result.child).toBe('child');
        });

        it('should properly handle transaction results', async () => {
            const complexResult = await executeTransaction(async (client) => {
                const results = [];

                // Multiple operations with results
                const createResult = await client.query('CREATE TEMP TABLE test_results (id SERIAL, data JSONB)');
                results.push('table-created');

                const insertResult = await client.query('INSERT INTO test_results (data) VALUES ($1), ($2) RETURNING id',
                    [{ type: 'test1' }, { type: 'test2' }]);
                results.push(`inserted-${insertResult.rows.length}-rows`);

                const selectResult = await client.query('SELECT data FROM test_results ORDER BY id');
                results.push(`selected-${selectResult.rows.length}-rows`);

                return {
                    operations: results,
                    data: selectResult.rows
                };
            });

            expect(complexResult.operations).toEqual([
                'table-created',
                'inserted-2-rows',
                'selected-2-rows'
            ]);
            expect(complexResult.data).toHaveLength(2);
        });

        it('should handle empty transactions', async () => {
            const result = await executeTransaction(async (client) => {
                // No operations, just return a value
                return 'empty-transaction';
            });

            expect(result).toBe('empty-transaction');
        });
    });
});
