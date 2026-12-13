/**
 * Schema creation utilities for workflow_logs table
 */

export function createWorkflowLogsTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS workflow_logs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workflow_id UUID NOT NULL,
            step_id UUID NOT NULL,
            workflow_name VARCHAR(255) NOT NULL,
            step_name VARCHAR(255) NOT NULL,
            timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            level VARCHAR(10) NOT NULL CHECK (level IN ('info', 'error', 'warn', 'debug')),
            message TEXT NOT NULL,
            data JSONB NOT NULL DEFAULT '{}',
            seq BIGINT NOT NULL DEFAULT 0,
            source VARCHAR(10) NOT NULL DEFAULT 'step' CHECK (source IN ('step', 'system')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    `;
}

export function createWorkflowLogsIndexes(): string {
    return `
        CREATE INDEX IF NOT EXISTS idx_wf_logs_workflow_id ON workflow_logs(workflow_id);
        CREATE INDEX IF NOT EXISTS idx_wf_logs_step_id ON workflow_logs(step_id);
        CREATE INDEX IF NOT EXISTS idx_wf_logs_workflow_name ON workflow_logs(workflow_name);
        CREATE INDEX IF NOT EXISTS idx_wf_logs_step_name ON workflow_logs(step_name);
        CREATE INDEX IF NOT EXISTS idx_wf_logs_timestamp ON workflow_logs(timestamp);
        CREATE INDEX IF NOT EXISTS idx_wf_logs_timestamp_seq ON workflow_logs(timestamp, seq);
    `;
}

export function createWorkflowLogsMigrations(): string {
    return `
        ALTER TABLE workflow_logs ADD COLUMN IF NOT EXISTS seq BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE workflow_logs ALTER COLUMN step_id DROP NOT NULL;
        ALTER TABLE workflow_logs ALTER COLUMN step_name DROP NOT NULL;
        ALTER TABLE workflow_logs ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'step';
    `;
}

export function generateSchemaSQL(): string[] {
    return [
        createWorkflowLogsTable(),
        createWorkflowLogsIndexes(),
        createWorkflowLogsMigrations(),
    ];
}
