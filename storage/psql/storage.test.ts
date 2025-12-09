import { describe, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { PsqlWorkflowStorage } from './storage';
import { createWorkflowStorageTests } from '../storage.test';
import fs from 'fs';
import path from 'path';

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

        // Read and execute schema
        const schemaPath = path.join(__dirname, 'schema.sql');
        const schemaSQL = fs.readFileSync(schemaPath, 'utf8');

        // Execute the entire schema file as one statement
        try {
            await pool.query(schemaSQL);
        } catch (error: any) {
            // Ignore "already exists" errors for tables/indexes
            if (!error.message.includes('already exists') && !error.message.includes('does not exist')) {
                throw error;
            }
        }
    }, 30000); // 30 second timeout for setup

    afterAll(async () => {
        if (pool) {
            await pool.end();
        }
    });

    beforeEach(async () => {
        // Clean up test data between tests
        try {
            await pool.query('DELETE FROM step_instances');
            await pool.query('DELETE FROM workflow_instances');
        } catch (error) {
            // Ignore errors if tables don't exist yet
        }
    });

    // Run all interface tests against PostgreSQL implementation
    createWorkflowStorageTests(() => new PsqlWorkflowStorage(pool));
});
