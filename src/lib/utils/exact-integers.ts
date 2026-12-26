/*
 * JavaScript rounds integers above 2^53, while Kubernetes keeps them up to 2^63 and rounds larger
 * ones the same way. Resources go to the cluster as JSON, which cannot hold a BigInt. So the parsers
 * return a BigInt for an integer in between, and `getInexactIntegerError` refuses the resource.
 */

/** Whether this number may be the rounded form of an integer that Kubernetes keeps exactly. */
export function isInexactInteger(value: number): boolean {
	return Number.isInteger(value) && !Number.isSafeInteger(value) && Math.abs(value) <= 2 ** 63;
}

/** Parse JSON, with a BigInt for an integer that would be sent on as another one. */
export function parseExactJson(text: string): unknown {
	return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
		if (typeof value !== 'number' || !isInexactInteger(value)) return value;
		const source = context?.source ?? '';
		return /^-?\d+$/.test(source) && source !== String(value) ? BigInt(source) : value;
	});
}

/** `JSON.stringify` for comparing values that can hold a BigInt, which is not equal to any text. */
export function toComparableJson(value: unknown): string | undefined {
	return JSON.stringify(value, (_key, child: unknown) =>
		typeof child === 'bigint' ? `\0${child}` : child
	);
}

function findBigInt(value: unknown, path: string[], seen: Set<object>): string[] | null {
	if (typeof value === 'bigint') return path;
	// YAML aliases can repeat the same object many times.
	if (typeof value !== 'object' || value === null || seen.has(value)) return null;
	seen.add(value);
	for (const [key, child] of Object.entries(value)) {
		const found = findBigInt(child, [...path, key], seen);
		if (found) return found;
	}
	return null;
}

/** Why a resource cannot be saved when it holds a BigInt, or null. */
export function getInexactIntegerError(resource: unknown): string | null {
	const path = findBigInt(resource, [], new Set());
	return path
		? `${path.join('.')} is too large a number for Gyre, which shows and saves it rounded. Use kubectl for this resource, or put the exact number in quotes if the field takes text.`
		: null;
}
