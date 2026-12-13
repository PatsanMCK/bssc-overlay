<script lang="ts">
	import winterDark from '$lib/assets/saba-mark-winter-dark.png';
	import winterLight from '$lib/assets/saba-mark-winter-light.png';

	let {
		variant = 'dark',
		alt = '',
		class: className = ''
	}: {
		variant?: 'dark' | 'light';
		alt?: string;
		class?: string;
	} = $props();

	const defaultSrc = $derived(variant === 'light' ? '/saba-mark-white.png' : '/saba-mark-black.png');
	const winterSrc = $derived(variant === 'light' ? winterLight : winterDark);
</script>

<img src={defaultSrc} {alt} class="saba-mark saba-mark-default {className}" />
<img
	src={winterSrc}
	{alt}
	loading="lazy"
	decoding="async"
	class="saba-mark saba-mark-winter {className}"
/>

<style>
	.saba-mark-winter {
		display: none !important;
	}

	:global(.stage-root[data-theme='winter']) .saba-mark-default {
		display: none !important;
	}

	:global(.stage-root[data-theme='winter']) .saba-mark-winter {
		display: block !important;
	}
</style>
