import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryRateLimiter, RateLimiter, WorkflowRateLimits } from './rate-limiter';

// Factory function for easy implementation swapping
// To test different implementations, just change this one line:
// const createRateLimiter = (limits: WorkflowRateLimits, globalLimit?: number) => new RedisRateLimiter(limits, globalLimit);
// const createRateLimiter = (limits: WorkflowRateLimits, globalLimit?: number) => new DatabaseRateLimiter(limits, globalLimit);
const createRateLimiter = (limits: WorkflowRateLimits, globalLimit?: number) => new InMemoryRateLimiter(limits, globalLimit);

describe('RateLimiter Interface', () => {
    describe('Workflow-specific limits', () => {
        let rateLimiter: RateLimiter;
        let limits: WorkflowRateLimits;

        beforeEach(() => {
            limits = {
                'workflow-a': { maxConcurrent: 2 },
                'workflow-b': { maxConcurrent: 1 },
                'workflow-c': { maxConcurrent: 0 } // No capacity
            };
            rateLimiter = createRateLimiter(limits);
        });

        it('should allow starting workflows within limits', () => {
            expect(rateLimiter.canStartWorkflow('workflow-a')).toBe(true);
            expect(rateLimiter.canStartWorkflow('workflow-b')).toBe(true);
        });

        it('should prevent starting workflows over limits', () => {
            // Start workflow-a twice (at limit)
            rateLimiter.recordWorkflowStart('workflow-a', 'wf-a-1');
            rateLimiter.recordWorkflowStart('workflow-a', 'wf-a-2');

            // Should not allow third instance
            expect(rateLimiter.canStartWorkflow('workflow-a')).toBe(false);

            // Start workflow-b once (at limit)
            rateLimiter.recordWorkflowStart('workflow-b', 'wf-b-1');

            // Should not allow second instance
            expect(rateLimiter.canStartWorkflow('workflow-b')).toBe(false);
        });

        it('should prevent starting workflows with zero limit', () => {
            expect(rateLimiter.canStartWorkflow('workflow-c')).toBe(false);
        });

        it('should allow unlimited workflows when no limit specified', () => {
            expect(rateLimiter.canStartWorkflow('workflow-unlimited')).toBe(true);
            rateLimiter.recordWorkflowStart('workflow-unlimited', 'wf-ul-1');
            expect(rateLimiter.canStartWorkflow('workflow-unlimited')).toBe(true);
        });

        it('should track active counts correctly', () => {
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(0);

            rateLimiter.recordWorkflowStart('workflow-a', 'wf-a-1');
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(1);

            rateLimiter.recordWorkflowStart('workflow-a', 'wf-a-2');
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(2);

            rateLimiter.recordWorkflowEnd('workflow-a', 'wf-a-2');
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(1);
        });

        it('should handle workflow end for non-existent workflow', () => {
            expect(rateLimiter.getActiveCount('non-existent')).toBe(0);
            rateLimiter.recordWorkflowEnd('non-existent', 'no-such-id');
            expect(rateLimiter.getActiveCount('non-existent')).toBe(0);
        });
    });

    describe('Global limits', () => {
        let rateLimiter: RateLimiter;

        beforeEach(() => {
            const limits: WorkflowRateLimits = {
                'limited-workflow': { maxConcurrent: 5 } // Higher than global limit
            };
            rateLimiter = createRateLimiter(limits, 3); // Global limit of 3
        });

        it('should respect global limit for unlimited workflows', () => {
            // Start 3 unlimited workflows
            rateLimiter.recordWorkflowStart('unlimited-1', 'wf-ul1');
            rateLimiter.recordWorkflowStart('unlimited-2', 'wf-ul2');
            rateLimiter.recordWorkflowStart('unlimited-3', 'wf-ul3');

            // Should not allow 4th unlimited workflow
            expect(rateLimiter.canStartWorkflow('unlimited-4')).toBe(false);
        });

        it('should respect workflow-specific limit over global limit', () => {
            // Limited workflow should respect its own limit (5) even though global is 3
            expect(rateLimiter.canStartWorkflow('limited-workflow')).toBe(true);
            rateLimiter.recordWorkflowStart('limited-workflow', 'wf-limited-1');
            expect(rateLimiter.getActiveCount('limited-workflow')).toBe(1);
        });

        it('should respect global limit for workflows without specific limits', () => {
            // Fill global capacity with unlimited workflows
            rateLimiter.recordWorkflowStart('unlimited-a', 'wf-ua');
            rateLimiter.recordWorkflowStart('unlimited-b', 'wf-ub');
            rateLimiter.recordWorkflowStart('unlimited-c', 'wf-uc');

            // Limited workflow should still be allowed (respects its own limit)
            expect(rateLimiter.canStartWorkflow('limited-workflow')).toBe(true);
        });
    });

    describe('Mixed scenarios', () => {
        let rateLimiter: RateLimiter;

        beforeEach(() => {
            const limits: WorkflowRateLimits = {
                'limited-a': { maxConcurrent: 1 },
                'limited-b': { maxConcurrent: 2 }
            };
            rateLimiter = createRateLimiter(limits, 10);
        });

        it('should handle multiple workflow types independently', () => {
            // Fill limited-a
            rateLimiter.recordWorkflowStart('limited-a', 'wf-la1');
            expect(rateLimiter.canStartWorkflow('limited-a')).toBe(false);

            // limited-b should still be available
            expect(rateLimiter.canStartWorkflow('limited-b')).toBe(true);
            rateLimiter.recordWorkflowStart('limited-b', 'wf-lb1');
            rateLimiter.recordWorkflowStart('limited-b', 'wf-lb2');
            expect(rateLimiter.canStartWorkflow('limited-b')).toBe(false);

            // Unlimited should still be available
            expect(rateLimiter.canStartWorkflow('unlimited')).toBe(true);
        });

        it('should calculate total active count correctly', () => {
            expect(rateLimiter.getTotalActiveCount()).toBe(0);

            rateLimiter.recordWorkflowStart('limited-a', 'wf-la1');
            expect(rateLimiter.getTotalActiveCount()).toBe(1);

            rateLimiter.recordWorkflowStart('limited-b', 'wf-lb1');
            rateLimiter.recordWorkflowStart('limited-b', 'wf-lb2');
            expect(rateLimiter.getTotalActiveCount()).toBe(3);

            rateLimiter.recordWorkflowStart('unlimited', 'wf-ul1');
            expect(rateLimiter.getTotalActiveCount()).toBe(4);

            rateLimiter.recordWorkflowEnd('limited-a', 'wf-la1');
            expect(rateLimiter.getTotalActiveCount()).toBe(3);
        });
    });

    describe('Edge cases', () => {
        it('should handle empty limits configuration', () => {
            const rateLimiter = createRateLimiter({});
            expect(rateLimiter.canStartWorkflow('any-workflow')).toBe(true);
        });

        it('should handle undefined global limit', () => {
            const limits: WorkflowRateLimits = {
                'limited': { maxConcurrent: 1 }
            };
            const rateLimiter = createRateLimiter(limits); // No global limit

            // Should allow unlimited workflows
            expect(rateLimiter.canStartWorkflow('unlimited')).toBe(true);
            rateLimiter.recordWorkflowStart('unlimited', 'wf-ul1');
            rateLimiter.recordWorkflowStart('unlimited', 'wf-ul2');
            rateLimiter.recordWorkflowStart('unlimited', 'wf-ul3');
            expect(rateLimiter.canStartWorkflow('unlimited')).toBe(true);
        });

        it('should reject negative limits', () => {
            const limits: WorkflowRateLimits = {
                'negative-limit': { maxConcurrent: -1 }
            };

            // Should throw an error when creating rate limiter with negative limits
            expect(() => createRateLimiter(limits)).toThrow('Workflow limit for \'negative-limit\' cannot be negative');
        });

        it('should be idempotent for double recordWorkflowStart on same workflow ID', () => {
            const rateLimiter = createRateLimiter({ 'limited': { maxConcurrent: 1 } });
            rateLimiter.recordWorkflowStart('limited', 'wf-same');
            rateLimiter.recordWorkflowStart('limited', 'wf-same');
            expect(rateLimiter.getActiveCount('limited')).toBe(1);
        });

        it('should be idempotent for double recordWorkflowEnd on same workflow ID', () => {
            const rateLimiter = createRateLimiter({ 'limited': { maxConcurrent: 1 } });
            rateLimiter.recordWorkflowStart('limited', 'wf-same');
            rateLimiter.recordWorkflowEnd('limited', 'wf-same');
            rateLimiter.recordWorkflowEnd('limited', 'wf-same');
            expect(rateLimiter.getActiveCount('limited')).toBe(0);
        });

        it('should not decrement count for unknown workflow ID on recordWorkflowEnd', () => {
            const rateLimiter = createRateLimiter({ 'limited': { maxConcurrent: 1 } });
            rateLimiter.recordWorkflowStart('limited', 'wf-known');
            rateLimiter.recordWorkflowEnd('limited', 'wf-unknown');
            expect(rateLimiter.getActiveCount('limited')).toBe(1);
        });
    });
});
