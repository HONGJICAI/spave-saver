import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  scanDirectory,
  findDuplicates,
  findSimilarMedia,
  getImageThumbnail,
  findEmptyItems,
  findBrokenFiles,
  fixFileExtensions,
  deleteFiles,
  getStorageStats,
  getCompressionPlugins,
  setPluginQuality,
  scanCompressibleFiles,
  cancelCompressScan,
  compressFilesInPlace,
  type CompressScanProgress,
  getSkipCacheInfo,
  clearSkipCache,
  getConfig,
  setConfig,
  resetConfig,
  detectTools,
} from './index';
import { resetMockConfig, defaultConfig } from '../../mock/config';
import { mockCompressScanTiming, mockScanStepMs } from '../../mock/compressScan';

// Mock Tauri API
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

describe('API Layer', () => {
  describe('Web Mode', () => {
    beforeEach(async () => {
      // Ensure we're in web mode
      vi.stubGlobal('__TAURI_INTERNALS__', undefined);
      // The mock skip cache is module state; reset it so tests stay independent
      await clearSkipCache();
      // The mock config persists to localStorage; reset it too
      resetMockConfig();
      // The compress scan mock delays each step to keep its progress bar
      // visible in web mode; tests don't need to wait for it
      mockCompressScanTiming.stepMs = 0;
    });

    it('scanDirectory returns mock data in web mode', async () => {
      const result = await scanDirectory('/test/path');
      
      expect(result).toBeDefined();
      expect(result.files).toBeInstanceOf(Array);
      expect(result.total_size).toBeGreaterThan(0);
    });

    it('findDuplicates returns mock data in web mode', async () => {
      const result = await findDuplicates(['/test/path']);
      
      expect(result).toBeInstanceOf(Array);
      if (result.length > 0) {
        expect(result[0]).toHaveProperty('hash');
        expect(result[0]).toHaveProperty('files');
        expect(result[0]).toHaveProperty('total_size');
      }
    });

    it('findSimilarMedia returns image groups with dimensions in web mode', async () => {
      const result = await findSimilarMedia(['/test/path'], 0.9);

      expect(result).toBeInstanceOf(Array);
      expect(result.length).toBeGreaterThan(0);
      expect(result[0]).toHaveProperty('similarity_score');
      expect(result[0]).toHaveProperty('files');
      expect(result[0].media_kind).toBe('Image');
      // Files carry pixel dimensions so the UI can show resolution / keep-best
      expect(result.every(g => g.files.every(f => typeof f.width === 'number' && typeof f.height === 'number'))).toBe(true);
    });

    it('findSimilarMedia defaults to images and a video-only request finds nothing', async () => {
      // Video similarity is not implemented; like the backend, the mock returns
      // no video groups for a video-only request.
      const videoOnly = await findSimilarMedia(['/test/path'], 0.5, ['Video']);
      expect(videoOnly).toEqual([]);
    });

    it('findSimilarMedia surfaces a permission error for "locked" paths', async () => {
      await expect(findSimilarMedia(['/data/locked'], 0.5)).rejects.toThrow(
        'Permission denied (os error 13)'
      );
    });

    it('getImageThumbnail returns a data URL in web mode', async () => {
      const url = await getImageThumbnail('/test/path/photos/sunset.jpg', 160);
      expect(url.startsWith('data:image/')).toBe(true);
    });

    it('findEmptyItems returns empty files and folders in web mode', async () => {
      const result = await findEmptyItems(['/test/path']);

      expect(result.empty_files.length).toBeGreaterThan(0);
      expect(result.empty_folders.length).toBeGreaterThan(0);
      expect(result.empty_files.every(p => typeof p === 'string')).toBe(true);
      expect(result.empty_folders.every(p => typeof p === 'string')).toBe(true);
    });

    it('findEmptyItems mock includes items that demo every delete failure mode', async () => {
      const result = await findEmptyItems(['/test/path']);

      // "locked" items fail deletion with a permission error
      expect(result.empty_files.some(p => p.includes('locked'))).toBe(true);
      expect(result.empty_folders.some(p => p.includes('locked'))).toBe(true);
      // "usb-drive" items fail trash-mode deletion, succeed permanently
      expect(result.empty_folders.some(p => p.includes('usb-drive'))).toBe(true);
    });

    it('findEmptyItems merges results across multiple paths', async () => {
      const single = await findEmptyItems(['/a']);
      const merged = await findEmptyItems(['/a', '/b']);

      expect(merged.empty_files.length).toBe(single.empty_files.length * 2);
      expect(merged.empty_folders.length).toBe(single.empty_folders.length * 2);
    });

    it('findBrokenFiles returns mock data in web mode', async () => {
      const result = await findBrokenFiles(['/test/path']);

      expect(result).toBeInstanceOf(Array);
      expect(result.length).toBeGreaterThan(0);
      expect(result[0]).toHaveProperty('path');
      expect(result[0]).toHaveProperty('size');
      expect(result[0]).toHaveProperty('category');
      expect(result[0]).toHaveProperty('reason');
      expect(result.every(b => b.reason.length > 0)).toBe(true);
    });

    it('findBrokenFiles mock covers both broken categories', async () => {
      const result = await findBrokenFiles(['/test/path']);
      const categories = new Set(result.map(b => b.category));

      expect(categories.has('corrupted')).toBe(true);
      expect(categories.has('extension_mismatch')).toBe(true);
    });

    it('findBrokenFiles mismatches carry a suggested extension, corrupted do not', async () => {
      const result = await findBrokenFiles(['/test/path']);

      const mismatch = result.find(b => b.category === 'extension_mismatch');
      expect(mismatch?.suggested_extension).toBeTruthy();

      const corrupted = result.find(b => b.category === 'corrupted');
      expect(corrupted?.suggested_extension == null).toBe(true);
    });

    it('fixFileExtensions renames misnamed files in web mode', async () => {
      const results = await fixFileExtensions(['/photos/scan.jpg']);

      expect(results).toHaveLength(1);
      expect(results[0].success).toBe(true);
      expect(results[0].new_path).toBe('/photos/scan.pdf');
    });

    it('fixFileExtensions mock reports a permission failure for locked files', async () => {
      const results = await fixFileExtensions(['/locked/report.png']);

      expect(results[0].success).toBe(false);
      expect(results[0].error).toBeTruthy();
    });

    it('findBrokenFiles merges results across multiple paths', async () => {
      const single = await findBrokenFiles(['/a']);
      const merged = await findBrokenFiles(['/a', '/b']);

      expect(merged.length).toBe(single.length * 2);
    });

    it('getStorageStats returns mock data in web mode', async () => {
      const result = await getStorageStats(['/test/path']);
      
      expect(result).toBeDefined();
      expect(result).toHaveProperty('total_size');
      expect(result).toHaveProperty('total_files');
      expect(result).toHaveProperty('images');
    });

    it('deleteFiles reports per-file results in web mode', async () => {
      const results = await deleteFiles(['/file1.txt', '/locked/file2.txt']);

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ path: '/file1.txt', success: true });
      expect(results[1].success).toBe(false);
      expect(results[1].error).toBeTruthy();
    });

    it('deleteFiles mock simulates a volume without a trash directory', async () => {
      // Trash mode fails for the USB-drive file...
      const trashed = await deleteFiles(['/usb-drive/video.mp4'], 'trash');
      expect(trashed[0].success).toBe(false);
      expect(trashed[0].error).toContain('no trash directory');

      // ...and retrying with permanent deletion succeeds
      const permanent = await deleteFiles(['/usb-drive/video.mp4'], 'permanent');
      expect(permanent[0].success).toBe(true);
    });

    it('getCompressionPlugins returns all three plugins with quality in web mode', async () => {
      const plugins = await getCompressionPlugins();

      expect(plugins.map(p => p.name)).toEqual([
        'Image ZIP to WebP ZIP',
        'WebP Converter',
        'Animated WebP Converter',
      ]);
      for (const plugin of plugins) {
        expect(plugin.description).toBeTruthy();
        expect(plugin.quality).toBe(85);
      }
    });

    it('setPluginQuality resolves in web mode', async () => {
      await expect(setPluginQuality('WebP Converter', 60)).resolves.toBeUndefined();
    });

    it('setPluginQuality persists quality so getCompressionPlugins reflects it', async () => {
      await setPluginQuality('WebP Converter', 50);

      const plugins = await getCompressionPlugins();
      const webp = plugins.find(p => p.name === 'WebP Converter');
      expect(webp?.quality).toBe(50);
      // Other plugins keep their default
      expect(plugins.find(p => p.name === 'Animated WebP Converter')?.quality).toBe(85);

      // It is stored in the config (the single source of truth)
      expect((await getConfig()).plugin_quality['WebP Converter']).toBe(50);
    });

    it('setPluginQuality clamps out-of-range quality like the backend', async () => {
      await setPluginQuality('WebP Converter', 250);
      expect((await getConfig()).plugin_quality['WebP Converter']).toBe(100);
    });

    it('resetConfig clears persisted plugin quality back to the default', async () => {
      await setPluginQuality('WebP Converter', 40);
      expect((await getCompressionPlugins()).find(p => p.name === 'WebP Converter')?.quality).toBe(40);

      await resetConfig();
      const plugins = await getCompressionPlugins();
      expect(plugins.find(p => p.name === 'WebP Converter')?.quality).toBe(85);
    });

    it('scanCompressibleFiles returns compressible and rejected lists in web mode', async () => {
      const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);

      expect(result.compressible.length).toBeGreaterThan(0);
      expect(result.compressible[0]).toHaveProperty('path');
      expect(result.compressible[0]).toHaveProperty('estimated_savings');
      expect(result.compressible[0]).toHaveProperty('plugin_name');

      expect(result.rejected.length).toBeGreaterThan(0);
      expect(result.rejected[0].rejection_reasons[0]).toHaveProperty('plugin_name');
      expect(result.rejected[0].rejection_reasons[0]).toHaveProperty('reason');
    });

    describe('compressible-files scan progress and cancellation', () => {
      it('reports discovery then inspection progress and completes', async () => {
        const updates: CompressScanProgress[] = [];
        const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter'], undefined, p =>
          updates.push(p)
        );

        expect(result.cancelled).toBe(false);
        const firstInspect = updates.findIndex(p => p.phase === 'inspecting');
        expect(firstInspect).toBeGreaterThan(0);

        // Discovering: a growing count, total unknown
        const discovering = updates.slice(0, firstInspect);
        expect(discovering.every(p => p.phase === 'discovering')).toBe(true);
        const found = discovering.map(p => (p.phase === 'discovering' ? p.files_found : -1));
        expect(found).toEqual([...found].sort((a, b) => a - b));
        expect(found[found.length - 1]).toBeGreaterThan(0);

        // Inspecting: 0..total, one update per candidate plus a final one
        const inspecting = updates.slice(firstInspect);
        expect(inspecting.every(p => p.phase === 'inspecting')).toBe(true);
        const total = result.compressible.length + result.rejected.length;
        expect(inspecting.map(p => (p.phase === 'inspecting' ? p.checked : -1))).toEqual(
          Array.from({ length: total + 1 }, (_, i) => i)
        );
        expect(inspecting.every(p => p.phase === 'inspecting' && p.total === total)).toBe(true);
        expect(updates.every(p => p.current_path.length > 0)).toBe(true);
      });

      it('works without a progress callback', async () => {
        const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
        expect(result.cancelled).toBe(false);
        expect(result.compressible.length).toBeGreaterThan(0);
      });

      it('cancelling while discovering returns no results', async () => {
        const updates: CompressScanProgress[] = [];
        const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter'], undefined, p => {
          updates.push(p);
          if (p.phase === 'discovering' && updates.length === 2) {
            void cancelCompressScan();
          }
        });

        expect(result).toEqual({ compressible: [], rejected: [], cancelled: true });
        expect(updates).toHaveLength(2);
        expect(updates.some(p => p.phase === 'inspecting')).toBe(false);
      });

      it('cancelling while inspecting returns the files checked so far', async () => {
        const full = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);

        const updates: CompressScanProgress[] = [];
        const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter'], undefined, p => {
          updates.push(p);
          if (p.phase === 'inspecting' && p.checked === 2) {
            void cancelCompressScan();
          }
        });

        expect(result.cancelled).toBe(true);
        // The file being checked when the cancel arrived still finishes
        expect(result.compressible.length + result.rejected.length).toBe(3);
        expect(result.compressible).toEqual(full.compressible.slice(0, 3));
        const last = updates[updates.length - 1];
        expect(last).toMatchObject({ phase: 'inspecting', checked: 2 });
      });

      it('cancelling with no scan running does not affect later scans', async () => {
        await expect(cancelCompressScan()).resolves.toBeUndefined();
        const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
        expect(result.cancelled).toBe(false);
        expect(result.compressible.length).toBeGreaterThan(0);
      });

      it('one cancel stops every scan in progress', async () => {
        const scans = [
          scanCompressibleFiles(['/a'], ['WebP Converter']),
          scanCompressibleFiles(['/b'], ['WebP Converter']),
        ];
        await cancelCompressScan();
        const results = await Promise.all(scans);
        expect(results.every(r => r.cancelled)).toBe(true);
      });

      it('empty-dir scans report no progress', async () => {
        const onProgress = vi.fn();
        const result = await scanCompressibleFiles(['/data/empty-dir'], ['WebP Converter'], undefined, onProgress);
        expect(result).toEqual({ compressible: [], rejected: [], cancelled: false });
        expect(onProgress).not.toHaveBeenCalled();
      });

      it('unknown plugins reject before any progress', async () => {
        const onProgress = vi.fn();
        await expect(
          scanCompressibleFiles(['/test/path'], ['No Such Plugin'], undefined, onProgress)
        ).rejects.toBe('Active plugin not found: No Such Plugin');
        expect(onProgress).not.toHaveBeenCalled();
      });

      it('"slow-disk" paths make every mock step 10x slower (to demo Cancel)', () => {
        mockCompressScanTiming.stepMs = 40;
        expect(mockScanStepMs(['/photos'])).toBe(40);
        expect(mockScanStepMs(['/photos', '/mnt/slow-disk/comics'])).toBe(400);
      });
    });

    it('compressFilesInPlace returns compressed status with backup in web mode', async () => {
      const results = await compressFilesInPlace(['/photos/a.png'], ['WebP Converter']);

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe('compressed');
      expect(results[0].success).toBe(true);
      expect(results[0].backup_path).toBe('/photos/a.png.bak');
      expect(results[0].savings).toBeGreaterThan(0);
      expect(results[0].warnings).toEqual([]);
    });

    it('compressFilesInPlace reports partial archive conversions with warnings', async () => {
      const results = await compressFilesInPlace(
        ['/comics/chapter-partial.cbz'],
        ['Image ZIP to WebP ZIP']
      );

      expect(results[0].status).toBe('compressed');
      expect(results[0].success).toBe(true);
      expect(results[0].plugin_name).toBe('Image ZIP to WebP ZIP');
      expect(results[0].backup_path).toBe('/comics/chapter-partial.cbz.bak');
      expect(results[0].savings).toBe(
        (results[0].original_size ?? 0) - (results[0].compressed_size ?? 0)
      );
      expect(results[0].warnings?.length).toBeGreaterThan(0);
      for (const warning of results[0].warnings ?? []) {
        // Same shape as the backend: "<entry>: <reason>; kept as is"
        expect(warning).toMatch(/^[^:]+: .+; kept as is$/);
      }
    });

    it('compressFilesInPlace partial result omits backup_path when backups are disabled', async () => {
      const results = await compressFilesInPlace(
        ['/comics/chapter-partial.cbz'],
        ['Image ZIP to WebP ZIP'],
        false
      );

      expect(results[0].status).toBe('compressed');
      expect(results[0].backup_path).toBeUndefined();
      expect(results[0].warnings?.length).toBeGreaterThan(0);
    });

    it('scanCompressibleFiles mock includes a CBZ archive and an encrypted ZIP rejection', async () => {
      const result = await scanCompressibleFiles(['/test/path'], ['Image ZIP to WebP ZIP']);

      expect(result.compressible.some(f => f.path.endsWith('.cbz'))).toBe(true);
      const encrypted = result.rejected.find(f => f.path.includes('encrypted'));
      expect(encrypted?.rejection_reasons[0]).toEqual({
        plugin_name: 'Image ZIP to WebP ZIP',
        reason: 'ZIP archive contains encrypted entries'
      });
    });

    it('compressFilesInPlace mock covers all three result states', async () => {
      const results = await compressFilesInPlace(
        ['/photos/a.png', '/photos/already-tiny.png', '/photos/locked.png'],
        ['WebP Converter']
      );

      expect(results.map(r => r.status)).toEqual(['compressed', 'skipped', 'failed']);

      const skipped = results[1];
      expect(skipped.success).toBe(true);
      expect(skipped.reason).toContain('not smaller');
      expect(skipped.backup_path).toBeUndefined();

      const failed = results[2];
      expect(failed.success).toBe(false);
      expect(failed.error).toBeTruthy();
      expect(failed.error_code).toBe('backup_failed');
    });

    it('compressFilesInPlace classifies corrupt files as corrupt_file', async () => {
      const results = await compressFilesInPlace(['/photos/corrupt.png'], ['WebP Converter']);

      expect(results[0].status).toBe('failed');
      expect(results[0].success).toBe(false);
      expect(results[0].error_code).toBe('corrupt_file');
      expect(results[0].error).toContain('Failed to open image');
    });

    it('compressFilesInPlace classifies files with no active plugin as unsupported_format', async () => {
      const results = await compressFilesInPlace(['/photos/unsupported.png'], ['WebP Converter']);

      expect(results[0].status).toBe('failed');
      expect(results[0].success).toBe(false);
      expect(results[0].error_code).toBe('unsupported_format');
      expect(results[0].error).toContain('No active plugin');
    });

    it('compressFilesInPlace omits backup_path when backups are disabled', async () => {
      const results = await compressFilesInPlace(['/photos/a.png'], ['WebP Converter'], false);

      expect(results[0].status).toBe('compressed');
      expect(results[0].backup_path).toBeUndefined();
    });

    it('skip cache info and clear resolve in web mode', async () => {
      const info = await getSkipCacheInfo();
      expect(info.entries).toBeGreaterThanOrEqual(0);
      await expect(clearSkipCache()).resolves.toBeGreaterThanOrEqual(0);
    });

    it('scanCompressibleFiles mock includes files that will skip and fail', async () => {
      const result = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
      const paths = result.compressible.map(f => f.path);

      expect(paths.some(p => p.includes('already-tiny'))).toBe(true);
      expect(paths.some(p => p.includes('locked'))).toBe(true);
    });

    it('a full scan-then-compress-all demo run surfaces multiple failure categories with more than one file each', async () => {
      const scan = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
      const paths = scan.compressible.map(f => f.path);

      const results = await compressFilesInPlace(paths, ['WebP Converter']);
      const failed = results.filter(r => r.status === 'failed');

      const counts = new Map<string, number>();
      for (const r of failed) {
        const code = r.error_code ?? 'unknown';
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }

      // The Failed table's per-category breakdown/filter chips are only a
      // meaningful demo if the default scan produces more than one failure
      // category, and more than one file within at least one of them.
      expect(counts.size).toBeGreaterThan(1);
      expect([...counts.values()].some(count => count > 1)).toBe(true);
      expect(counts.get('backup_failed')).toBeGreaterThanOrEqual(2);
      expect(counts.get('corrupt_file')).toBeGreaterThanOrEqual(2);
      expect(counts.get('unsupported_format')).toBeGreaterThanOrEqual(2);

      // ...and at least one partial (compressed with warnings) result
      expect(
        results.some(r => r.status === 'compressed' && (r.warnings?.length ?? 0) > 0)
      ).toBe(true);
    });

    it('setPluginQuality rejects unknown plugins with the backend error string', async () => {
      await expect(setPluginQuality('No Such Plugin', 50)).rejects.toBe(
        'Plugin not found: No Such Plugin'
      );
    });

    it('scanCompressibleFiles rejects unknown active plugins like the backend', async () => {
      await expect(scanCompressibleFiles(['/test/path'], ['No Such Plugin'])).rejects.toBe(
        'Active plugin not found: No Such Plugin'
      );
    });

    it('compressFilesInPlace reports missing files as File not found', async () => {
      const results = await compressFilesInPlace(['/photos/missing.png'], ['WebP Converter']);

      expect(results[0].status).toBe('failed');
      expect(results[0].success).toBe(false);
      expect(results[0].error).toBe('File not found');
      expect(results[0].error_code).toBe('not_found');
    });

    it('findSimilarMedia honors the threshold like the backend', async () => {
      const [all, some, none] = await Promise.all([
        findSimilarMedia(['/test/path'], 0),
        findSimilarMedia(['/test/path'], 0.96),
        findSimilarMedia(['/test/path'], 1),
      ]);

      // Three image groups at scores 0.98 / 0.95 / 0.91
      expect(all).toHaveLength(3);
      expect(some.map(g => g.similarity_score)).toEqual([0.98]);
      expect(none).toEqual([]);
    });

    it('paths containing "empty-dir" return empty results across scan APIs', async () => {
      const [scan, duplicates, similar, empty, broken, stats, compressible] = await Promise.all([
        scanDirectory('/data/empty-dir'),
        findDuplicates(['/data/empty-dir']),
        findSimilarMedia(['/data/empty-dir'], 0.5),
        findEmptyItems(['/data/empty-dir']),
        findBrokenFiles(['/data/empty-dir']),
        getStorageStats(['/data/empty-dir']),
        scanCompressibleFiles(['/data/empty-dir'], ['WebP Converter']),
      ]);

      expect(scan.file_count).toBe(0);
      expect(scan.files).toEqual([]);
      expect(duplicates).toEqual([]);
      expect(similar).toEqual([]);
      expect(empty).toEqual({ empty_files: [], empty_folders: [] });
      expect(broken).toEqual([]);
      expect(stats.total_files).toBe(0);
      expect(stats.total_size).toBe(0);
      expect(compressible).toEqual({ compressible: [], rejected: [], cancelled: false });
    });

    describe('excludePaths filter', () => {
      it('scanDirectory drops files at or beneath an excluded path', async () => {
        const all = await scanDirectory('/test/path');
        const filtered = await scanDirectory('/test/path', { excludePaths: ['/test/path/Videos'] });

        expect(filtered.files.length).toBe(all.files.length - 1);
        expect(filtered.files.some(f => f.path.includes('/Videos/'))).toBe(false);
        // file_count and total_size are recomputed from what's left
        expect(filtered.file_count).toBe(filtered.files.length);
        expect(filtered.total_size).toBe(filtered.files.reduce((s, f) => s + f.size, 0));
        expect(filtered.total_size).toBeLessThan(all.total_size);
      });

      it('scanDirectory exclusion is component-wise, not a string prefix', async () => {
        // Excluding "/test/path/Video" must NOT drop files under "/Videos/"
        const filtered = await scanDirectory('/test/path', { excludePaths: ['/test/path/Video'] });
        expect(filtered.files.some(f => f.path.includes('/Videos/'))).toBe(true);
      });

      it('findEmptyItems drops empty files and folders beneath an excluded path', async () => {
        const filtered = await findEmptyItems(['/test/path'], { excludePaths: ['/test/path/locked'] });

        expect(filtered.empty_files.some(p => p.includes('/locked/'))).toBe(false);
        expect(filtered.empty_folders.some(p => p.includes('/locked/'))).toBe(false);
        // Unrelated items survive
        expect(filtered.empty_files.length).toBeGreaterThan(0);
        expect(filtered.empty_folders.length).toBeGreaterThan(0);
      });

      it('findBrokenFiles drops files beneath an excluded path', async () => {
        const all = await findBrokenFiles(['/test/path']);
        const filtered = await findBrokenFiles(['/test/path'], { excludePaths: ['/test/path/locked'] });

        expect(filtered.length).toBe(all.length - 1);
        expect(filtered.some(b => b.path.includes('/locked/'))).toBe(false);
      });

      it('findDuplicates trims excluded files and drops groups left with one file', async () => {
        // "/test/path/backup" holds one file from group 1 (trimmed to 2 copies)
        // and one from group 2 (which then collapses to a single file = no group)
        const filtered = await findDuplicates(['/test/path'], { excludePaths: ['/test/path/backup'] });

        expect(filtered.every(g => g.files.every(f => !f.path.includes('/backup/')))).toBe(true);
        // Group 1 survives with 2 files, its totals recomputed
        const group1 = filtered.find(g => g.hash === 'abc123def456789a');
        expect(group1?.count).toBe(2);
        expect(group1?.files.length).toBe(2);
        expect(group1?.total_size).toBe(group1!.files.reduce((s, f) => s + f.size, 0));
        // Group 2 collapsed to one file and is gone
        expect(filtered.some(g => g.hash === 'def456789abc123b')).toBe(false);
      });

      it('an empty or absent excludePaths list keeps everything', async () => {
        const baseline = await scanDirectory('/test/path');
        const emptyList = await scanDirectory('/test/path', { excludePaths: [] });
        const absent = await scanDirectory('/test/path', {});

        expect(emptyList.files.length).toBe(baseline.files.length);
        expect(absent.files.length).toBe(baseline.files.length);
      });
    });

    it('skipped compressions are remembered and excluded from the next scan until cleared', async () => {
      // A file whose compression produced no size reduction is remembered...
      await compressFilesInPlace(['/path/to/already-tiny.png'], ['WebP Converter']);
      expect((await getSkipCacheInfo()).entries).toBe(1);

      // ...the next scan rejects it with the backend's cached-result reason...
      const scan = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
      expect(scan.compressible.some(f => f.path.includes('already-tiny'))).toBe(false);
      const cached = scan.rejected.find(f => f.path.includes('already-tiny'));
      expect(cached?.rejection_reasons[0].reason).toContain('cached result');

      // ...and clearing the cache makes it compressible again
      expect(await clearSkipCache()).toBe(1);
      expect((await getSkipCacheInfo()).entries).toBe(0);
      const rescan = await scanCompressibleFiles(['/test/path'], ['WebP Converter']);
      expect(rescan.compressible.some(f => f.path.includes('already-tiny'))).toBe(true);
    });

    it('getConfig returns the default configuration in web mode', async () => {
      const config = await getConfig();

      expect(config).toEqual(defaultConfig());
      expect(config.image_similarity_threshold).toBe(0.9);
      expect(config.default_delete_mode).toBe('trash');
      expect(config.default_compress_backup).toBe(true);
      expect(config.scan.exclude_patterns.length).toBeGreaterThan(0);
    });

    it('setConfig persists changes so the next getConfig returns them', async () => {
      const config = await getConfig();
      config.image_similarity_threshold = 0.7;
      config.default_delete_mode = 'permanent';
      config.default_compress_backup = false;

      const saved = await setConfig(config);
      expect(saved.image_similarity_threshold).toBe(0.7);

      const reloaded = await getConfig();
      expect(reloaded.image_similarity_threshold).toBe(0.7);
      expect(reloaded.default_delete_mode).toBe('permanent');
      expect(reloaded.default_compress_backup).toBe(false);
    });

    it('setConfig rejects out-of-range thresholds with the backend error string', async () => {
      const config = await getConfig();
      config.image_similarity_threshold = 5;

      await expect(setConfig(config)).rejects.toContain('between 0.0 and 1.0');
    });

    it('setConfig rejects an invalid delete mode like the backend', async () => {
      const config = await getConfig();
      // @ts-expect-error deliberately invalid to exercise the validation path
      config.default_delete_mode = 'shred';

      await expect(setConfig(config)).rejects.toContain("'trash' or 'permanent'");
    });

    it('setConfig rejects a max_concurrent_tasks below 1', async () => {
      const config = await getConfig();
      config.max_concurrent_tasks = 0;

      await expect(setConfig(config)).rejects.toContain('at least 1');
    });

    it('resetConfig restores defaults and persists them in web mode', async () => {
      // Change something and confirm it stuck...
      const config = await getConfig();
      config.image_similarity_threshold = 0.6;
      config.default_delete_mode = 'permanent';
      await setConfig(config);
      expect((await getConfig()).image_similarity_threshold).toBe(0.6);

      // ...then reset returns and persists the defaults
      const defaults = await resetConfig();
      expect(defaults).toEqual(defaultConfig());

      const reloaded = await getConfig();
      expect(reloaded.image_similarity_threshold).toBe(0.9);
      expect(reloaded.default_delete_mode).toBe('trash');
    });

    it('detectTools reports both available and missing tools in web mode', async () => {
      const tools = await detectTools();

      const names = tools.map(t => t.name);
      expect(names).toContain('ffmpeg');
      expect(names).toContain('cwebp');

      // The mock deliberately covers both states the backend can report
      expect(tools.some(t => t.available)).toBe(true);
      expect(tools.some(t => !t.available)).toBe(true);

      const ffmpeg = tools.find(t => t.name === 'ffmpeg');
      expect(ffmpeg?.available).toBe(true);
      expect(ffmpeg?.version).toBeTruthy();

      const cwebp = tools.find(t => t.name === 'cwebp');
      expect(cwebp?.available).toBe(false);
      expect(cwebp?.path == null).toBe(true);
    });
  });

  describe('Tauri Mode', () => {
    beforeEach(() => {
      // Mock Tauri environment
      vi.stubGlobal('__TAURI_INTERNALS__', {});
    });

    it('detects Tauri mode correctly', () => {
      expect('__TAURI_INTERNALS__' in window).toBe(true);
    });
  });
});
