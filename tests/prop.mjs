import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let hooksInstalled = false;

export function registerSvelteKitLibHooks() {
	if (hooksInstalled) return;
	hooksInstalled = true;
	const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
	const srcLibDir = path.join(rootDir, 'src', 'lib');
	registerHooks({
		resolve(specifier, context, nextResolve) {
			const tryFile = (basePath) => {
				for (const candidate of [basePath, `${basePath}.ts`, `${basePath}.mjs`, `${basePath}.js`]) {
					if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
						return { url: pathToFileURL(candidate).href, shortCircuit: true };
					}
				}
				return null;
			};
			if (specifier.startsWith('$lib/')) {
				const hit = tryFile(path.join(srcLibDir, specifier.slice(5)));
				if (hit) return hit;
			}
			if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
				const hit = tryFile(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
				if (hit) return hit;
			}
			return nextResolve(specifier, context);
		}
	});
}

export function createRng(seed = 0x5eed1234) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (min, max) => Math.floor(next() * (max - min + 1)) + min;
	const float = (min, max) => next() * (max - min) + min;
	const bool = (p = 0.5) => next() < p;
	const pick = (arr) => arr[int(0, arr.length - 1)];
	const str = (len, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789') => {
		let out = '';
		for (let i = 0; i < len; i++) out += alphabet[int(0, alphabet.length - 1)];
		return out;
	};
	const hex = (len) => str(len, '0123456789abcdef');
	const weirdNumber = () =>
		pick([NaN, Infinity, -Infinity, -0, 0, -1, -999999, 0.5, 1, 42, 100, 1e12, float(-500, 500)]);
	const shuffle = (arr) => {
		const copy = [...arr];
		for (let i = copy.length - 1; i > 0; i--) {
			const j = int(0, i);
			[copy[i], copy[j]] = [copy[j], copy[i]];
		}
		return copy;
	};
	return { next, int, float, bool, pick, str, hex, weirdNumber, shuffle };
}

/**
 * Deterministic randomized property test runner.
 * Reports exact seed, trial index, and serialized counterexample on failure.
 */
export function forAll(trials, seed, gen, prop) {
	const rng = createRng(seed);
	for (let i = 0; i < trials; i++) {
		const sample = gen(rng, i);
		try {
			prop(sample, i);
		} catch (err) {
			let serialized;
			try {
				serialized = JSON.stringify(sample, (_k, v) =>
					typeof v === 'number' && !Number.isFinite(v) ? String(v) : v
				);
			} catch {
				serialized = String(sample);
			}
			const detail = err instanceof Error ? err.message : String(err);
			throw new Error(
				`Property failed on trial ${i}/${trials} (seed=0x${(seed >>> 0).toString(16)}): ${detail}\nCounterexample: ${serialized}`
			);
		}
	}
}
