-- Drop tables if they exist (for test database recreation)
DROP TABLE IF EXISTS step_instances;
DROP TABLE IF EXISTS workflow_instances;

-- Workflow instances table
CREATE TABLE workflow_instances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    status VARCHAR(50) NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'retry', 'aborted')),
    data JSONB NOT NULL,
    status_messages TEXT,
    status_data JSONB,
    retry_count INTEGER DEFAULT 0,
    retry_delay_ms INTEGER DEFAULT 1000,
    leased_until TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Step instances table
CREATE TABLE step_instances (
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

-- Index for faster queries
CREATE INDEX idx_workflow_instances_status ON workflow_instances(status);
CREATE INDEX idx_step_instances_workflow_id ON step_instances(workflow_id);
CREATE INDEX idx_step_instances_status ON step_instances(status);
