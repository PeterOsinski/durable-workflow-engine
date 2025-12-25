/**
 * Schema creation utilities for PostgreSQL workflow engine storage
 */

/**
 * Generate schema creation SQL for workflow_instances table
 */
export function createWorkflowInstancesTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS workflow_instances (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name VARCHAR(255) NOT NULL,
            status VARCHAR(50) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'retry', 'aborted')),
            data JSONB NOT NULL,
            status_messages TEXT,
            status_data JSONB,
            retry_count INTEGER DEFAULT 0,
            retry_delay_ms INTEGER DEFAULT 1000,
            custom_id VARCHAR(32),
            leased_until TIMESTAMP WITH TIME ZONE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS trace_id UUID;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS execute_after TIMESTAMP WITH TIME ZONE
    `;
}

/**
 * Generate schema creation SQL for step_instances table
 */
export function createStepInstancesTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS step_instances (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workflow_id UUID NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
            step_name VARCHAR(255) NOT NULL,
            status VARCHAR(50) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'retry', 'aborted')),
            data JSONB NOT NULL,
            status_messages TEXT,
            status_data JSONB,
            retry_count INTEGER DEFAULT 0,
            retry_delay_ms INTEGER DEFAULT 1000,
            retry_after TIMESTAMP WITH TIME ZONE,
            leased_until TIMESTAMP WITH TIME ZONE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
    `;
}

/**
 * Generate schema creation SQL for workflow_groups table
 */
export function createWorkflowGroupsTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS workflow_groups (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name VARCHAR(255),
            total_tasks INTEGER NOT NULL DEFAULT 0,
            completed_tasks INTEGER NOT NULL DEFAULT 0,
            failed_tasks INTEGER NOT NULL DEFAULT 0,
            waiting_workflow_id UUID REFERENCES workflow_instances(id) ON DELETE CASCADE,
            status VARCHAR(50) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'failed')),
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
    `;
}

/**
 * Generate schema creation SQL for workflow_group_members table
 */
export function createWorkflowGroupMembersTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS workflow_group_members (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            group_id UUID NOT NULL REFERENCES workflow_groups(id) ON DELETE CASCADE,
            workflow_id UUID NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            UNIQUE(group_id, workflow_id)
        );
    `;
}

/**
 * Generate schema creation SQL for indexes
 */
export function createIndexes(): string {
    return `
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_status ON workflow_instances(status);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_instances_custom_id ON workflow_instances(custom_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_trace_id ON workflow_instances(trace_id);
        CREATE INDEX IF NOT EXISTS idx_step_instances_workflow_id ON step_instances(workflow_id);
        CREATE INDEX IF NOT EXISTS idx_step_instances_status ON step_instances(status);
        CREATE INDEX IF NOT EXISTS idx_workflow_groups_waiting_workflow ON workflow_groups(waiting_workflow_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_group_members_group ON workflow_group_members(group_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_group_members_workflow ON workflow_group_members(workflow_id);
    `;
}

/**
 * Generate all necessary schema creation SQL statements
 */
export function generateSchemaSQL(): string[] {
    return [
        createWorkflowInstancesTable(),
        createStepInstancesTable(),
        createWorkflowGroupsTable(),
        createWorkflowGroupMembersTable(),
        createIndexes()
    ];
}
