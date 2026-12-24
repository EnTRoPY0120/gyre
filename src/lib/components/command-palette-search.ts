import Fuse, { type FuseResult, type IFuseOptions } from 'fuse.js';
import { highlightText } from './command-palette-highlighting.js';
import type { CommandItem, SearchResult } from './CommandPaletteTypes.js';

function isKeywordMatch(text: string, query: string): boolean {
	const trimmed = query.trim().toLowerCase();
	return trimmed.length > 0 && text.toLowerCase().includes(trimmed);
}

export function buildCommandPaletteSearchResult(
	item: CommandItem,
	labelIndices: readonly [number, number][] | undefined,
	descriptionIndices: readonly [number, number][] | undefined,
	query: string
): SearchResult {
	return {
		item,
		labelSegments: highlightText(item.label, labelIndices),
		descSegments: item.description ? highlightText(item.description, descriptionIndices) : null,
		labelKeyword: isKeywordMatch(item.label, query),
		descKeyword: isKeywordMatch(item.description ?? '', query)
	};
}

const FUSE_OPTIONS: IFuseOptions<CommandItem> = {
	keys: [
		{ name: 'label', weight: 2 },
		{ name: 'description', weight: 1 },
		{ name: 'category', weight: 0.5 },
		{ name: 'keywords', weight: 1.5 }
	],
	threshold: 0.4,
	includeScore: true,
	includeMatches: true
};

const MAX_NAMED_RESULTS = 20;

function toSearchResult({ item, matches }: FuseResult<CommandItem>, query: string): SearchResult {
	const indicesOf = (key: string) => matches?.find((match) => match.key === key)?.indices;
	return buildCommandPaletteSearchResult(item, indicesOf('label'), indicesOf('description'), query);
}

/** Search the fixed commands, and the resources of the cluster by name. The better match is first. */
export function createCommandSearch(commands: CommandItem[], named: CommandItem[]) {
	const commandFuse = new Fuse(commands, FUSE_OPTIONS);
	// Names can be long, with the interesting part at the end, and there can be many of them.
	const namedFuse = new Fuse(named, {
		...FUSE_OPTIONS,
		keys: ['label', 'keywords'],
		threshold: 0.2,
		ignoreLocation: true
	});

	return (query: string): SearchResult[] => {
		const groups = [
			commandFuse.search(query),
			namedFuse.search(query, { limit: MAX_NAMED_RESULTS })
		];
		return groups
			.sort(([a], [b]) => (a?.score ?? 1) - (b?.score ?? 1))
			.flat()
			.map((result) => toSearchResult(result, query));
	};
}
