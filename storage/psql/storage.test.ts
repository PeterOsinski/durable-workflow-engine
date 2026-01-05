import { describe, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { PsqlWorkflowStorage } from './storage';
import { createWorkflowStorageTests } from '../storage.test';
import { createWaitStateTests } from '../wait-state.test';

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
});
