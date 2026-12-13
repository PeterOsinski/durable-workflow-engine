/** Test-only helpers for the workflow engine's own suite. */
export async function sleep(milliseconds: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}
