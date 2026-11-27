import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseAdapter = adapter({
	out: 'build'
});

/** @type {import('@sveltejs/kit').Adapter} */
const wrappedAdapter = {
	name: 'bssc-adapter-node',
	async adapt(builder) {
		await baseAdapter.adapt(builder);
		const previewsBuildDir = path.resolve('build', 'client', 'previews');
		try {
			const entries = await fs.readdir(previewsBuildDir, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isFile()) continue;
				const ext = path.extname(entry.name).toLowerCase();
				if (ext === '.mp4' || ext === '.webm' || ext === '.mov') {
					await fs.unlink(path.join(previewsBuildDir, entry.name)).catch(() => {});
				}
			}
		} catch {
			// build/client/previews may not exist
		}
	}
};

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: wrappedAdapter
	}
};

export default config;
