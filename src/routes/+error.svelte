<script lang="ts">
	import { page } from '$app/state';

	const status = $derived(page.status ?? 404);
	const isNotFound = $derived(status === 404);
	const pathname = $derived(page.url.pathname || '/');
	const errorMessage = $derived(page.error?.message?.trim() || '');

	const heading = $derived(isNotFound ? 'Page not found' : 'Broadcast route error');
	const description = $derived(
		isNotFound
			? 'No scene, desk, or endpoint is registered at this address. Check the path or jump straight to an active route.'
			: errorMessage || 'An unexpected error interrupted this route. Return to the hub or reload.'
	);

	function goBack() {
		if (typeof window !== 'undefined' && window.history.length > 1) {
			window.history.back();
		} else if (typeof window !== 'undefined') {
			window.location.href = '/';
		}
	}
</script>

<svelte:head>
	<title>{status} — {heading} | BSSC Broadcast Overlay</title>
</svelte:head>

<main class="err-shell">
	<article class="err-plate" aria-labelledby="err-heading">
		<div class="edge-bars" aria-hidden="true">
			<span class="edge-p1"></span>
			<span class="edge-p2"></span>
		</div>

		<header class="err-header">
			<a class="brand" href="/">
				<span class="mark-box">
					<img src="/saba-mark-black.png" alt="BSSC Logo" />
				</span>
				<span class="brand-text">
					<span class="brand-name display">Beat Saber Saba Cup</span>
					<span class="brand-sub">BSSC Broadcast System</span>
				</span>
			</a>

			<div class="status-stamp display tabular" aria-label="HTTP status {status}">
				{status}
			</div>
		</header>

		<div class="err-body">
			<section class="code-col" aria-hidden="true">
				<div class="big-code display tabular">{status}</div>
				<div class="path-box">
					<span class="path-label">Requested path</span>
					<code class="path-val">{pathname}</code>
				</div>
			</section>

			<section class="info-col">
				<h1 id="err-heading" class="display">{heading}</h1>
				<p class="err-desc">{description}</p>

				{#if !isNotFound && errorMessage && description !== errorMessage}
					<p class="err-detail"><code>{errorMessage}</code></p>
				{/if}

				<nav class="err-actions" aria-label="Available routes">
					<a class="action-btn primary" href="/control" data-sveltekit-reload>
						<span class="action-title display">Control Desk</span>
						<span class="action-meta">Operator controls & live scenes</span>
					</a>

					<a class="action-btn" href="/overlay">
						<span class="action-title display">OBS Overlay</span>
						<span class="action-meta">1920×1080 broadcast canvas</span>
					</a>
				</nav>

				<div class="err-foot">
					<a class="foot-link" href="/">Return to Hub</a>
					<button type="button" class="foot-link" onclick={goBack}>Go Back</button>
				</div>
			</section>
		</div>
	</article>
</main>

<style>
	.err-shell {
		min-height: 100vh;
		background: var(--bg-ground);
		color: var(--ink-primary);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 32px 24px;
	}

	.err-plate {
		position: relative;
		width: 100%;
		max-width: 860px;
		background: var(--bg-plate);
		border: 2px solid var(--line-strong);
		box-shadow: 12px 12px 0 var(--bg-elevated);
		overflow: hidden;
	}

	.edge-bars {
		display: grid;
		grid-template-columns: 1fr 1fr;
		height: 4px;
		width: 100%;
	}

	.edge-p1 {
		background: var(--accent-p1);
	}

	.edge-p2 {
		background: var(--accent-p2);
	}

	.err-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		padding: 24px 36px;
		border-bottom: 1.5px solid var(--line-mid);
		background: var(--bg-ground);
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 16px;
		text-decoration: none;
		color: var(--ink-primary);
	}

	.brand:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 4px;
	}

	.mark-box {
		width: 48px;
		height: 48px;
		background: var(--bg-invert);
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.mark-box img {
		width: 34px;
		height: auto;
	}

	.brand-text {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.brand-name {
		font-size: 16px;
		font-weight: 900;
		line-height: 1.15;
	}

	.brand-sub {
		font-size: 13px;
		font-weight: 500;
		color: var(--ink-muted);
	}

	.status-stamp {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		font-size: 14px;
		font-weight: 900;
		padding: 6px 14px;
		letter-spacing: 0.04em;
		flex-shrink: 0;
	}

	.err-body {
		display: grid;
		grid-template-columns: minmax(220px, 280px) 1fr;
	}

	.code-col {
		padding: 36px;
		background: var(--bg-ground);
		border-right: 1.5px solid var(--line-subtle);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 32px;
	}

	.big-code {
		font-size: clamp(68px, 10vw, 96px);
		font-weight: 900;
		line-height: 0.92;
		letter-spacing: -0.04em;
		color: var(--ink-primary);
	}

	.path-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-top: 20px;
		border-top: 1px solid var(--line-subtle);
	}

	.path-label {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-muted);
	}

	.path-val {
		display: block;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 13px;
		line-height: 1.45;
		color: var(--ink-primary);
		background: var(--bg-elevated);
		border: 1px solid var(--line-mid);
		padding: 8px 10px;
		word-break: break-all;
	}

	.info-col {
		padding: 36px;
		display: flex;
		flex-direction: column;
		gap: 24px;
	}

	h1 {
		font-size: 28px;
		font-weight: 900;
		line-height: 1.15;
		color: var(--ink-primary);
	}

	.err-desc {
		font-size: 15px;
		line-height: 1.55;
		color: var(--ink-secondary);
		max-width: 46ch;
	}

	.err-detail {
		font-size: 13px;
		color: var(--ink-danger);
	}

	.err-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 14px;
		margin-top: 4px;
	}

	.action-btn {
		text-decoration: none;
		color: var(--ink-primary);
		background: var(--bg-ground);
		border: 2px solid var(--line-bold);
		padding: 18px 20px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		transition:
			background 160ms var(--ease-snap),
			border-color 160ms var(--ease-snap),
			transform 160ms var(--ease-snap);
	}

	.action-btn:hover {
		border-color: var(--line-strong);
		background: var(--bg-elevated);
	}

	.action-btn:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 3px;
	}

	.action-btn.primary {
		background: var(--bg-invert);
		color: var(--ink-on-invert);
		border-color: var(--line-strong);
	}

	.action-btn.primary:hover {
		background: var(--ink-secondary);
		border-color: var(--ink-secondary);
	}

	.action-title {
		font-size: 16px;
		font-weight: 900;
		line-height: 1.2;
	}

	.action-meta {
		font-size: 13px;
		font-weight: 500;
		line-height: 1.4;
		color: var(--ink-secondary);
	}

	.action-btn.primary .action-meta {
		color: var(--ink-on-invert);
	}

	.err-foot {
		display: flex;
		align-items: center;
		gap: 12px;
		padding-top: 20px;
		border-top: 1px solid var(--line-subtle);
	}

	.foot-link {
		appearance: none;
		background: transparent;
		border: 1.5px solid var(--line-mid);
		color: var(--ink-primary);
		font-family: var(--font-body);
		font-size: 13px;
		font-weight: 600;
		padding: 8px 16px;
		text-decoration: none;
		cursor: pointer;
		transition:
			border-color 160ms var(--ease-snap),
			background 160ms var(--ease-snap);
	}

	.foot-link:hover {
		border-color: var(--line-strong);
		background: var(--bg-elevated);
	}

	.foot-link:focus-visible {
		outline: 2px solid var(--line-strong);
		outline-offset: 3px;
	}

	@media (max-width: 720px) {
		.err-shell {
			padding: 20px 16px;
		}

		.err-header {
			padding: 18px 20px;
		}

		.err-body {
			grid-template-columns: 1fr;
		}

		.code-col {
			padding: 24px 20px;
			border-right: none;
			border-bottom: 1.5px solid var(--line-subtle);
			gap: 20px;
		}

		.info-col {
			padding: 24px 20px;
		}

		.err-actions {
			grid-template-columns: 1fr;
		}
	}
</style>
