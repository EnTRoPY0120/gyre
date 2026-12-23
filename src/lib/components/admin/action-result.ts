import { applyAction, type ActionResult } from '$app/forms';
import { toast } from 'svelte-sonner';

/** Show why a form action failed. A toast stays visible above an open dialog; the page banner does not. */
export async function reportActionFailure(result: ActionResult): Promise<void> {
	if (result.type === 'failure') {
		toast.error(result.data?.error ?? 'The request failed. Please try again.');
	} else if (result.type === 'error') {
		toast.error(result.error?.message ?? 'The request failed. Please try again.');
	} else {
		await applyAction(result);
	}
}
