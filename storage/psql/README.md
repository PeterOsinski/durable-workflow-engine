# PostgreSQL Storage Tests

This directory contains tests for the PostgreSQL implementation of `WorkflowStorage`.

## Setup

1. **Install and start PostgreSQL** (if not already running):
   ```bash
   # On macOS with Homebrew
   brew install postgresql
   brew services start postgresql

   # Or start manually
   pg_ctl -D /usr/local/var/postgres start
   ```

2. **Set up the test database**:
   ```bash
   npm run setup:test-db
   ```

   This will:
   - Create the `workflow-unit-test` database (if it doesn't exist)
   - Run the schema from `schema.sql`
   - Set up tables and indexes

3. **Configure environment variables** (if needed):
   ```bash
   export POSTGRES_USER=your_username
   export POSTGRES_PASSWORD=your_password
   ```

## Running Tests

### Run PostgreSQL tests only:
```bash
npm run test:psql
```

### Run all storage tests:
```bash
npm test -- workflow-engine/storage/
```

## Test Structure

- **`storage.test.ts`** - PostgreSQL-specific test setup and execution
- **`setup-test-db.js`** - Database setup script
- **`schema.sql`** - Database schema definition

The tests use the same interface test suite as the mock implementation, ensuring consistent behavior across all storage implementations.

## Troubleshooting

### Connection Issues
- Make sure PostgreSQL is running on `localhost:5432`
- Check that the `workflow-unit-test` database exists
- Verify `POSTGRES_USER` and `POSTGRES_PASSWORD` environment variables

### Permission Issues
- Ensure your PostgreSQL user has permissions to create databases
- Try connecting as a superuser or with appropriate privileges

### Database Already Exists
The setup script handles existing databases gracefully and will skip creation if the database already exists.
