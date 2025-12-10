#!/usr/bin/env node

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();


async function setupTestDatabase() {
    const dbName = 'workflow-unit-test';

    const user = process.env.POSTGRES_USER || 'postgres';
    const password = process.env.POSTGRES_PASSWORD || 'root';
    const host = process.env.POSTGRES_HOST || 'localhost';
    const port = process.env.POSTGRES_PORT || 5432;

    console.log('Setting up PostgreSQL test database...');
    console.log(`Connecting as user: ${user}`);
    console.log(`Database: ${dbName}`);

    // Connection config - only include password if it's set
    const connectionConfig = {
        host,
        port,
        database: 'postgres',
        user,
        connectionTimeoutMillis: 5000,
    };

    if (password !== undefined && password !== '') {
        connectionConfig.password = password;
    }

    // First connect to default postgres database to create our test database
    const adminPool = new Pool(connectionConfig);

    try {
        // Check if database exists
        const dbCheck = await adminPool.query(
            "SELECT 1 FROM pg_database WHERE datname = $1",
            [dbName]
        );

        if (dbCheck.rows.length > 0) {
            console.log(`Dropping existing database '${dbName}'...`);
            // Terminate active connections first
            await adminPool.query(`
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE datname = $1 AND pid <> pg_backend_pid()
            `, [dbName]);
            await adminPool.query(`DROP DATABASE "${dbName}"`);
            console.log('Database dropped successfully');
        }

        console.log(`Creating database '${dbName}'...`);
        await adminPool.query(`CREATE DATABASE "${dbName}"`);
        console.log('Database created successfully');

        await adminPool.end();

        // Now connect to our test database and run schema
        const testPool = new Pool({
            host,
            port,
            database: dbName,
            user,
            password,
            connectionTimeoutMillis: 5000,
        });

        // Read and execute schema
        const schemaPath = path.join(__dirname, 'schema.sql');
        const schemaSQL = fs.readFileSync(schemaPath, 'utf8');

        console.log('Running schema setup...');

        // Execute the entire schema file as one statement
        try {
            await testPool.query(schemaSQL);
            console.log('Schema executed successfully');
        } catch (error) {
            // If it fails, try to ignore "already exists" errors for tables/indexes
            if (!error.message.includes('already exists') && !error.message.includes('does not exist')) {
                throw error;
            }
            console.log('Schema already exists, skipping...');
        }

        await testPool.end();
        console.log('✅ PostgreSQL test database setup complete!');
        console.log(`Database: ${dbName}`);
        console.log(`Host: ${host}:${port}`);
        console.log(`User: ${user}`);

    } catch (error) {
        console.error('❌ Setup failed:', error.message);
        console.error('\nTroubleshooting:');
        console.error('1. Make sure PostgreSQL is running: brew services start postgresql');
        console.error('2. Set POSTGRES_USER and POSTGRES_PASSWORD environment variables if needed');
        console.error('3. Make sure you have permissions to create databases');
        process.exit(1);
    }
}

if (require.main === module) {
    setupTestDatabase().catch(console.error);
}

module.exports = { setupTestDatabase };
