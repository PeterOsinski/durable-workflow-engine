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
            status VARCHAR(50) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'retry', 'aborted', 'waiting')),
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
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS execute_after TIMESTAMP WITH TIME ZONE;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS started_at TIMESTAMP WITH TIME ZONE;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS finished_at TIMESTAMP WITH TIME ZONE;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS force_start BOOLEAN DEFAULT false;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 5;
            ALTER TABLE workflow_instances ADD COLUMN IF NOT EXISTS initial_data JSONB;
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
            status VARCHAR(50) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'retry', 'aborted', 'waiting')),
            data JSONB NOT NULL,
            status_messages TEXT,
            status_data JSONB,
            retry_count INTEGER DEFAULT 0,
            retry_delay_ms INTEGER DEFAULT 1000,
            retry_after TIMESTAMP WITH TIME ZONE,
            leased_until TIMESTAMP WITH TIME ZONE,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );

        ALTER TABLE step_instances ADD COLUMN IF NOT EXISTS started_at TIMESTAMP WITH TIME ZONE;
        ALTER TABLE step_instances ADD COLUMN IF NOT EXISTS finished_at TIMESTAMP WITH TIME ZONE;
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
 * Generate schema creation SQL for time_delays table
 */
export function createTimeDelaysTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS time_delays (
            id VARCHAR(255) PRIMARY KEY,
            workflow_id UUID NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
            completion_time TIMESTAMP WITH TIME ZONE NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
    `;
}

/**
 * Generate schema creation SQL for wait_states table
 */
export function createWaitStatesTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS wait_states (
            workflow_id UUID PRIMARY KEY REFERENCES workflow_instances(id) ON DELETE CASCADE,
            wait_type VARCHAR(50) NOT NULL,
            wait_id VARCHAR(255) NOT NULL,
            timeout_at TIMESTAMP WITH TIME ZONE,
            options JSONB,
            status VARCHAR(50) NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'completed', 'cancelled')),
            result JSONB,
            completed_at TIMESTAMP WITH TIME ZONE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );

    `;
}

/**
 * Generate schema creation SQL for paused_workflow_names table
 */
export function createPausedWorkflowNamesTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS paused_workflow_names (
            name VARCHAR(255) PRIMARY KEY,
            mode VARCHAR(16) NOT NULL DEFAULT 'drain',
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );

        ALTER TABLE paused_workflow_names ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'drain';
    `;
}

/**
 * Generate schema creation SQL for step_once_results table
 */
export function createStepOnceResultsTable(): string {
    return `
        CREATE TABLE IF NOT EXISTS step_once_results (
            workflow_id UUID NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
            step_name VARCHAR(255) NOT NULL,
            action_name VARCHAR(255) NOT NULL,
            action_key VARCHAR(255) NOT NULL DEFAULT '',
            result JSONB NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
            PRIMARY KEY (workflow_id, step_name, action_name, action_key)
        );
    `;
}

/**
 * Generate schema creation SQL for indexes
 */
export function createIndexes(): string {
    return `
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_status ON workflow_instances(status);
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_name ON workflow_instances(name);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_instances_custom_id ON workflow_instances(custom_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_trace_id ON workflow_instances(trace_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_priority ON workflow_instances(priority DESC, created_at);
        CREATE INDEX IF NOT EXISTS idx_workflow_queue_fetch ON workflow_instances(name, priority DESC, created_at ASC) WHERE status IN ('pending', 'running', 'retry');
        CREATE INDEX IF NOT EXISTS idx_workflow_instances_created_name_status ON workflow_instances(created_at, name, status);
        CREATE INDEX IF NOT EXISTS idx_step_instances_workflow_id ON step_instances(workflow_id);
        CREATE INDEX IF NOT EXISTS idx_step_instances_status ON step_instances(status);
        CREATE INDEX IF NOT EXISTS idx_step_instances_order_index ON step_instances(order_index);
        CREATE INDEX IF NOT EXISTS idx_step_instances_pending ON step_instances(workflow_id, order_index) WHERE status IN ('pending', 'retry');
        CREATE INDEX IF NOT EXISTS idx_workflow_groups_waiting_workflow ON workflow_groups(waiting_workflow_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_group_members_group ON workflow_group_members(group_id);
        CREATE INDEX IF NOT EXISTS idx_workflow_group_members_workflow ON workflow_group_members(workflow_id);
        CREATE INDEX IF NOT EXISTS idx_time_delays_completion_time ON time_delays(completion_time);
        CREATE INDEX IF NOT EXISTS idx_wait_states_timeout_at ON wait_states(timeout_at);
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
        createTimeDelaysTable(),
        createWaitStatesTable(),
        createPausedWorkflowNamesTable(),
        createStepOnceResultsTable(),
        createIndexes()
    ];
}
