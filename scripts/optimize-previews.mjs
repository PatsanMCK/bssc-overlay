#!/usr/bin/env node
/**
 * Optimize local map preview videos in `static/previews/` for instant web/OBS streaming:
 *  - Ensures MP4 `moov` atom is at the front (`-movflags +faststart`) for instant frame 1.
 *  - Losslessly remuxes (<1s) already-compact H.264 yuv420p <=1080p clips missing faststart.
 *  - Transcodes oversized (>10 Mbps, >1080p, or non-H.264) clips to crisp stream-ready
 *    H.264 1080p (`crf 22`, `maxrate 8M`, `yuv420p`, AAC 160k, `+faststart`).
 *
 * Usage:
 *   npm run optimize:previews
 *   node scripts/optimize-previews.mjs [dir-or-file ...] [--dry-run] [--force] [--max-bitrate 10] [--crf 22]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm']);
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
	const opts = {
		targets: [],
		dryRun: false,
		force: false,
		maxBitrateMbps: 10,
		crf: 22
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--dry-run') opts.dryRun = true;
		else if (arg === '--force') opts.force = true;
		else if (arg === '--max-bitrate') {
			const n = Number(argv[++i]);
			if (!Number.isFinite(n) || n <= 0) {
				console.error(`Error: invalid --max-bitrate value "${argv[i] ?? ''}"`);
				process.exit(2);
			}
			opts.maxBitrateMbps = n;
		} else if (arg === '--crf') {
			const n = Number(argv[++i]);
			if (!Number.isFinite(n) || n < 10 || n > 35) {
				console.error(`Error: invalid --crf value "${argv[i] ?? ''}" (expected 10..35)`);
				process.exit(2);
			}
			opts.crf = Math.round(n);
		} else if (arg === '--help' || arg === '-h') {
			console.log(
				'Usage: node scripts/optimize-previews.mjs [dir-or-file ...] [--dry-run] [--force] [--max-bitrate 10] [--crf 22]'
			);
			process.exit(0);
		} else if (arg.startsWith('-')) {
			console.error(`Error: unknown option "${arg}"`);
			process.exit(2);
		} else {
			opts.targets.push(arg);
		}
	}
	if (opts.targets.length === 0) {
		opts.targets.push(path.join(ROOT_DIR, 'static', 'previews'));
	}
	return opts;
}

function checkTool(cmd) {
	const res = spawnSync(cmd, ['-version'], { stdio: 'ignore' });
	return res.status === 0;
}

/**
 * Inspect top-level ISO BMFF boxes in an MP4/MOV file to see if `moov` precedes `mdat`.
 */
function isMp4Faststart(filePath) {
	let fd;
	try {
		fd = fs.openSync(filePath, 'r');
		const fileSize = fs.fstatSync(fd).size;
		const header = Buffer.alloc(16);
		let offset = 0;
		let moovOffset = -1;
		let mdatOffset = -1;

		while (offset + 8 <= fileSize) {
			const bytesRead = fs.readSync(fd, header, 0, 16, offset);
			if (bytesRead < 8) break;
			let boxSize = header.readUInt32BE(0);
			const boxType = header.toString('ascii', 4, 8);
			let minSize = 8;
			if (boxSize === 1) {
				if (bytesRead < 16) break;
				const big = header.readBigUInt64BE(8);
				if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
				boxSize = Number(big);
				minSize = 16;
			} else if (boxSize === 0) {
				boxSize = fileSize - offset;
			}
			if (boxSize < minSize || offset + boxSize > fileSize) break;
			if (boxType === 'moov' && moovOffset === -1) moovOffset = offset;
			if (boxType === 'mdat' && mdatOffset === -1) mdatOffset = offset;
			if (moovOffset !== -1 && mdatOffset !== -1) break;
			offset += boxSize;
		}
		return moovOffset !== -1 && (mdatOffset === -1 || moovOffset < mdatOffset);
	} catch {
		return false;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

function probeVideo(filePath) {
	const res = spawnSync(
		'ffprobe',
		['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
		{ encoding: 'utf8' }
	);
	if (res.status !== 0 || !res.stdout) return null;
	try {
		const data = JSON.parse(res.stdout);
		const vStream = (data.streams || []).find((s) => s.codec_type === 'video');
		if (!vStream) return null;
		const aStream = (data.streams || []).find((s) => s.codec_type === 'audio');
		const bitRate = Number(data.format?.bit_rate || vStream.bit_rate || 0);
		return {
			codec: String(vStream.codec_name || '').toLowerCase(),
			audioCodec: aStream ? String(aStream.codec_name || '').toLowerCase() : null,
			pixFmt: String(vStream.pix_fmt || '').toLowerCase(),
			width: Number(vStream.width || 0),
			height: Number(vStream.height || 0),
			bitrateMbps: bitRate > 0 ? bitRate / 1_000_000 : 0,
			durationSec: Number(data.format?.duration || 0)
		};
	} catch {
		return null;
	}
}

function collectFiles(targets) {
	const out = [];
	for (const raw of targets) {
		const resolved = path.resolve(raw);
		if (!fs.existsSync(resolved)) {
			console.warn(`[warn] Path not found: ${resolved}`);
			continue;
		}
		const stat = fs.statSync(resolved);
		if (stat.isFile()) {
			if (VIDEO_EXTS.has(path.extname(resolved).toLowerCase())) out.push(resolved);
		} else if (stat.isDirectory()) {
			for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
				if (!entry.isFile() || entry.name.startsWith('.')) continue;
				if (VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) {
					out.push(path.join(resolved, entry.name));
				}
			}
		}
	}
	return out.sort();
}

function fmtMB(bytes) {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!checkTool('ffmpeg') || !checkTool('ffprobe')) {
		console.error('Error: ffmpeg and ffprobe are required on PATH.');
		console.error('Install on Debian/Ubuntu: sudo apt-get update && sudo apt-get install -y ffmpeg');
		process.exit(1);
	}

	const files = collectFiles(opts.targets);
	if (files.length === 0) {
		console.log('No preview videos found.');
		return;
	}

	let skipped = 0;
	let remuxed = 0;
	let transcoded = 0;
	let failed = 0;

	for (const filePath of files) {
		const ext = path.extname(filePath).toLowerCase();
		const name = path.basename(filePath);
		const origStat = fs.statSync(filePath);
		const info = probeVideo(filePath);
		if (!info) {
			console.error(`[fail] ${name}: ffprobe could not read video stream`);
			failed++;
			continue;
		}

		const faststart = ext === '.mp4' ? isMp4Faststart(filePath) : false;
		const audioOk =
			!info.audioCodec || info.audioCodec === 'aac' || info.audioCodec === 'mp3';
		const isStreamCodec =
			ext === '.mp4' &&
			info.codec === 'h264' &&
			info.pixFmt === 'yuv420p' &&
			audioOk &&
			info.width <= 1920 &&
			info.height <= 1080;
		const effectiveBitrateMbps =
			info.bitrateMbps > 0
				? info.bitrateMbps
				: info.durationSec > 0
					? (origStat.size * 8) / (info.durationSec * 1_000_000)
					: 0;
		const withinBitrate =
			effectiveBitrateMbps > 0 && effectiveBitrateMbps <= opts.maxBitrateMbps;

		if (!opts.force && isStreamCodec && withinBitrate && faststart) {
			console.log(
				`[skip] ${name} (${fmtMB(origStat.size)}, ${info.width}x${info.height}, ${effectiveBitrateMbps.toFixed(1)} Mbps, faststart)`
			);
			skipped++;
			continue;
		}

		const action = !opts.force && isStreamCodec && withinBitrate && !faststart ? 'remux' : 'transcode';
		const outPath =
			ext === '.mp4'
				? filePath
				: path.join(path.dirname(filePath), `${path.basename(filePath, ext)}.mp4`);
		if (outPath !== filePath && fs.existsSync(outPath) && !opts.force) {
			console.warn(
				`[skip] ${name}: target ${path.basename(outPath)} already exists (pass --force to overwrite)`
			);
			skipped++;
			continue;
		}
		const tmpPath = path.join(
			path.dirname(outPath),
			`.opt-tmp-${process.pid}-${path.basename(outPath)}.part`
		);

		console.log(
			`[${action}] ${name} (${fmtMB(origStat.size)}, ${info.width}x${info.height}, ${info.codec}/${info.pixFmt}, ${effectiveBitrateMbps.toFixed(1)} Mbps, faststart=${faststart})`
		);
		if (opts.dryRun) continue;

		const args =
			action === 'remux'
				? [
						'-y',
						'-hide_banner',
						'-loglevel',
						'error',
						'-i',
						filePath,
						'-map',
						'0:v:0',
						'-map',
						'0:a?',
						'-c',
						'copy',
						'-f',
						'mp4',
						'-movflags',
						'+faststart',
						tmpPath
					]
				: [
						'-y',
						'-hide_banner',
						'-loglevel',
						'error',
						'-i',
						filePath,
						'-map',
						'0:v:0',
						'-map',
						'0:a?',
						'-vf',
						"scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
						'-c:v',
						'libx264',
						'-preset',
						'veryfast',
						'-crf',
						String(opts.crf),
						'-maxrate',
						'8M',
						'-bufsize',
						'16M',
						'-pix_fmt',
						'yuv420p',
						'-c:a',
						'aac',
						'-b:a',
						'160k',
						'-f',
						'mp4',
						'-movflags',
						'+faststart',
						tmpPath
					];

		const run = spawnSync('ffmpeg', args, { stdio: 'inherit' });
		if (run.status !== 0 || !fs.existsSync(tmpPath) || !probeVideo(tmpPath)) {
			console.error(`[fail] ${name}: ffmpeg ${action} failed`);
			try {
				fs.unlinkSync(tmpPath);
			} catch {}
			failed++;
			continue;
		}

		try {
			fs.chmodSync(tmpPath, origStat.mode & 0o777);
			try {
				fs.chownSync(tmpPath, origStat.uid, origStat.gid);
			} catch {}
			const newSize = fs.statSync(tmpPath).size;
			fs.renameSync(tmpPath, outPath);
			if (outPath !== filePath) {
				fs.unlinkSync(filePath);
			}
			const pct = origStat.size > 0 ? Math.round((1 - newSize / origStat.size) * 100) : 0;
			console.log(
				`  -> ${path.basename(outPath)} ${fmtMB(newSize)} (${pct >= 0 ? `-${pct}%` : `+${-pct}%`}, faststart=true)`
			);
			if (action === 'remux') remuxed++;
			else transcoded++;
		} catch (err) {
			console.error(`[fail] ${name}: could not replace file:`, err);
			try {
				fs.unlinkSync(tmpPath);
			} catch {}
			failed++;
		}
	}

	console.log(
		`Done: ${remuxed} remuxed, ${transcoded} transcoded, ${skipped} skipped, ${failed} failed.`
	);
	if (failed > 0) process.exit(1);
}

main();
