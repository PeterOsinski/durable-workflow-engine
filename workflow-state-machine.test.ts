import { describe, it, expect } from 'vitest';
import { WorkflowStateMachine } from './workflow-state-machine';

describe('WorkflowStateMachine', () => {
    describe('canTransition', () => {
        it('should allow valid transitions', () => {
            expect(WorkflowStateMachine.canTransition('pending', 'running')).toBe(true);
            expect(WorkflowStateMachine.canTransition('pending', 'completed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('pending', 'failed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('pending', 'aborted')).toBe(true);
            expect(WorkflowStateMachine.canTransition('pending', 'waiting')).toBe(true);
            expect(WorkflowStateMachine.canTransition('running', 'completed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('running', 'failed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('running', 'aborted')).toBe(true);
            expect(WorkflowStateMachine.canTransition('running', 'waiting')).toBe(true);
            expect(WorkflowStateMachine.canTransition('waiting', 'running')).toBe(true);
            expect(WorkflowStateMachine.canTransition('waiting', 'aborted')).toBe(true);
        });

        it('should allow idempotent transitions (same status)', () => {
            expect(WorkflowStateMachine.canTransition('completed', 'completed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('failed', 'failed')).toBe(true);
            expect(WorkflowStateMachine.canTransition('running', 'running')).toBe(true);
        });

        it('should reject invalid transitions', () => {
            expect(WorkflowStateMachine.canTransition('completed', 'running')).toBe(false);
            expect(WorkflowStateMachine.canTransition('failed', 'completed')).toBe(false);
            expect(WorkflowStateMachine.canTransition('aborted', 'waiting')).toBe(false);
            expect(WorkflowStateMachine.canTransition('running', 'pending')).toBe(false);
        });

        it('should reject transitions from terminal states', () => {
            expect(WorkflowStateMachine.canTransition('completed', 'failed')).toBe(false);
            expect(WorkflowStateMachine.canTransition('failed', 'aborted')).toBe(false);
            expect(WorkflowStateMachine.canTransition('aborted', 'completed')).toBe(false);
        });
    });

    describe('isTerminal', () => {
        it('should identify terminal states', () => {
            expect(WorkflowStateMachine.isTerminal('completed')).toBe(true);
            expect(WorkflowStateMachine.isTerminal('failed')).toBe(true);
            expect(WorkflowStateMachine.isTerminal('aborted')).toBe(true);
        });

        it('should identify non-terminal states', () => {
            expect(WorkflowStateMachine.isTerminal('pending')).toBe(false);
            expect(WorkflowStateMachine.isTerminal('running')).toBe(false);
            expect(WorkflowStateMachine.isTerminal('waiting')).toBe(false);
        });
    });

    describe('getValidTransitions', () => {
        it('should return valid transitions for each state', () => {
            expect(WorkflowStateMachine.getValidTransitions('pending')).toEqual(['running', 'completed', 'failed', 'aborted', 'waiting']);
            expect(WorkflowStateMachine.getValidTransitions('running')).toEqual(['completed', 'failed', 'aborted', 'waiting']);
            expect(WorkflowStateMachine.getValidTransitions('waiting')).toEqual(['running', 'aborted']);
            expect(WorkflowStateMachine.getValidTransitions('completed')).toEqual([]);
            expect(WorkflowStateMachine.getValidTransitions('failed')).toEqual([]);
            expect(WorkflowStateMachine.getValidTransitions('aborted')).toEqual([]);
        });
    });

    describe('validateTransition', () => {
        it('should not throw for valid transitions', () => {
            expect(() => WorkflowStateMachine.validateTransition('pending', 'running')).not.toThrow();
            expect(() => WorkflowStateMachine.validateTransition('running', 'completed')).not.toThrow();
            expect(() => WorkflowStateMachine.validateTransition('completed', 'completed')).not.toThrow();
        });

        it('should throw for invalid transitions', () => {
            expect(() => WorkflowStateMachine.validateTransition('completed', 'running')).toThrow('Invalid workflow status transition: completed → running');
            expect(() => WorkflowStateMachine.validateTransition('failed', 'completed')).toThrow('Invalid workflow status transition: failed → completed');
        });
    });
});
