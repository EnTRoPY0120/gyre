<script lang="ts">
	// Stands in for the Monaco-backed editor in DOM tests: a plain bound textarea.
	let { value = $bindable() }: { value: string } = $props();
</script>

<textarea data-testid="editor" bind:value></textarea>
