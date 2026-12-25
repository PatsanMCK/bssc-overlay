<script lang="ts">
	import { untrack } from 'svelte';

	let {
		value,
		type = 'text',
		placeholder = '',
		class: className = '',
		min,
		max,
		step,
		ariaLabel,
		oninputValue,
		onenter
	}: {
		value: string | number;
		type?: 'text' | 'number' | 'password';
		placeholder?: string;
		class?: string;
		min?: number | string;
		max?: number | string;
		step?: number | string;
		ariaLabel?: string;
		oninputValue: (val: string) => void;
		onenter?: () => void;
	} = $props();

	let focused = $state(false);
	let lastExternal = untrack(() => (value == null ? '' : String(value)));
	let draft = $state(lastExternal);

	$effect(() => {
		const external = value == null ? '' : String(value);
		if (!focused && external !== lastExternal) {
			lastExternal = external;
			draft = external;
		}
	});
</script>

<input
	{type}
	class={className}
	{placeholder}
	{min}
	{max}
	{step}
	aria-label={ariaLabel}
	value={draft}
	onfocus={() => {
		focused = true;
		draft = value == null ? '' : String(value);
	}}
	onblur={() => {
		focused = false;
		const external = value == null ? '' : String(value);
		lastExternal = external;
		draft = external;
	}}
	oninput={(e) => {
		const v = (e.target as HTMLInputElement).value;
		draft = v;
		oninputValue(v);
	}}
	onkeydown={(e) => {
		if (e.key === 'Enter' && onenter) onenter();
	}}
/>
