import type {
  CompressibleFile,
  CompressScanProgress,
  RejectedFile,
  ScanCompressibleResult,
} from '$lib/api';
import { isKnownPlugin } from './plugins';
import { mockSkipCache } from './skipCache';

// Web-mode stand-in for the backend's scan_compressible_files /
// cancel_compress_scan pair. Like the backend it streams progress in two
// phases (discovering: walking the paths, total unknown; inspecting: asking
// the plugins about each candidate, checked/total known) and can be
// cancelled mid-scan, returning the files checked so far with
// `cancelled: true`.
//
// Trigger words in the scan paths:
// - "empty-dir": paths containing it contribute nothing, so a scan of only
//   such paths returns empty results at once (demos the empty state)
// - "slow-disk": every step takes 10x longer (about 9 s in total), long
//   enough to watch the progress bar and press Cancel in either phase
//
// The scan results below double as triggers for the compressFilesInPlace
// mock: "already-tiny", "locked", "corrupt", "unsupported", "partial" and
// "missing" demo the skipped/failed states. Several failure keywords appear
// more than once, and across more than one category, so a default
// scan-then-compress-all run actually shows a mixed Failed table (several
// categories, several items each) instead of a single lonely row — that's
// what makes the error_code breakdown/filter chips demo-able without
// hand-crafting a path list.

const MOCK_COMPRESSIBLE: CompressibleFile[] = [
  {
    path: "/path/to/image.png",
    original_size: 1024000,
    estimated_compressed_size: 716800,
    estimated_savings: 307200,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/wallpaper.png",
    original_size: 3145728,
    estimated_compressed_size: 2202010,
    estimated_savings: 943718,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/photos.zip",
    original_size: 5120000,
    estimated_compressed_size: 3686400,
    estimated_savings: 1433600,
    plugin_name: "Image ZIP to WebP ZIP"
  },
  {
    path: "/path/to/comics/chapter-01-partial.cbz",
    original_size: 8388608,
    estimated_compressed_size: 6039797,
    estimated_savings: 2348811,
    plugin_name: "Image ZIP to WebP ZIP"
  },
  {
    path: "/path/to/already-tiny.png",
    original_size: 98304,
    estimated_compressed_size: 72744,
    estimated_savings: 25560,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/locked.png",
    original_size: 512000,
    estimated_compressed_size: 358400,
    estimated_savings: 153600,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/locked-config.png",
    original_size: 460800,
    estimated_compressed_size: 322560,
    estimated_savings: 138240,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/corrupt-photo.png",
    original_size: 204800,
    estimated_compressed_size: 143360,
    estimated_savings: 61440,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/corrupt-scan.png",
    original_size: 307200,
    estimated_compressed_size: 215040,
    estimated_savings: 92160,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/unsupported-legacy.png",
    original_size: 655360,
    estimated_compressed_size: 458752,
    estimated_savings: 196608,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/unsupported-format.png",
    original_size: 819200,
    estimated_compressed_size: 573440,
    estimated_savings: 245760,
    plugin_name: "WebP Converter"
  },
  {
    path: "/path/to/missing-file.png",
    original_size: 409600,
    estimated_compressed_size: 286720,
    estimated_savings: 122880,
    plugin_name: "WebP Converter"
  }
];
const MOCK_REJECTED: RejectedFile[] = [
  {
    path: "/path/to/document.pdf",
    size: 2048000,
    extension: "pdf",
    rejection_reasons: [
      {
        plugin_name: "WebP Converter",
        reason: "File extension not supported"
      }
    ]
  },
  {
    path: "/path/to/private/scans-encrypted.zip",
    size: 3145728,
    extension: "zip",
    rejection_reasons: [
      {
        plugin_name: "Image ZIP to WebP ZIP",
        reason: "ZIP archive contains encrypted entries"
      }
    ]
  }
];


/**
 * How many files the mock "walks" while discovering. More than the
 * candidates below, like a real tree where most files are filtered out by
 * extension before any plugin looks at them.
 */
const MOCK_WALKED_FILES = 248;
/** Discovery progress updates per scan */
const DISCOVERY_STEPS = 8;

/**
 * Delay per mock step (one discovery update or one inspected file). Tests
 * set it to 0; the default keeps the progress bar visible for about a second.
 */
export const mockCompressScanTiming = { stepMs: 40 };

/** Step delay for a scan of `paths`: 10x slower for "slow-disk" paths */
export function mockScanStepMs(paths: string[]): number {
  const slow = paths.some(p => p.includes('slow-disk'));
  return mockCompressScanTiming.stepMs * (slow ? 10 : 1);
}

// Bumped by mockCancelCompressScan; a scan stops once the generation it
// started under changes (same scheme as the backend)
let generation = 0;

/** Stop every mock scan in progress, like cancel_compress_scan */
export function mockCancelCompressScan(): void {
  generation += 1;
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Skip-cache rejection for a file remembered as "no size reduction" */
function cachedRejection(file: CompressibleFile): RejectedFile {
  return {
    path: file.path,
    size: file.original_size,
    extension: file.path.split('.').pop() ?? '',
    rejection_reasons: [
      {
        plugin_name: file.plugin_name,
        reason: 'Previously produced no size reduction at quality 85 (cached result; file unchanged)',
      },
    ],
  };
}

export async function mockScanCompressibleFiles(
  paths: string[],
  activePlugins: string[],
  onProgress?: (progress: CompressScanProgress) => void
): Promise<ScanCompressibleResult> {
  // Mirrors the backend: unknown active plugin names abort the scan with
  // the same plain-string error a real invoke() would reject with
  for (const name of activePlugins) {
    if (!isKnownPlugin(name)) {
      return Promise.reject(`Active plugin not found: ${name}`);
    }
  }

  // Paths containing "empty-dir" contribute nothing, like the backend
  // scanning an empty or nonexistent directory (which reports no progress)
  if (!paths.some(p => !p.includes('empty-dir'))) {
    return { compressible: [], rejected: [], cancelled: false };
  }

  const startedUnder = generation;
  const isCancelled = () => generation !== startedUnder;
  const stepMs = mockScanStepMs(paths);
  const candidates: Array<CompressibleFile | RejectedFile> = [...MOCK_COMPRESSIBLE, ...MOCK_REJECTED];

  // Phase 1: discovering. A cancel here yields no results, like the backend
  // (nothing has been checked yet)
  for (let step = 1; step <= DISCOVERY_STEPS; step++) {
    await delay(stepMs);
    onProgress?.({
      phase: 'discovering',
      files_found: Math.round((MOCK_WALKED_FILES * step) / DISCOVERY_STEPS),
      current_path: candidates[(step - 1) % candidates.length].path,
    });
    if (isCancelled()) {
      return { compressible: [], rejected: [], cancelled: true };
    }
  }

  // Phase 2: inspecting. The file being checked when a cancel arrives still
  // finishes; nothing after it starts
  const compressible: CompressibleFile[] = [];
  const rejected: RejectedFile[] = [];
  const total = candidates.length;
  for (const [checked, file] of candidates.entries()) {
    if (isCancelled()) {
      return { compressible, rejected, cancelled: true };
    }
    onProgress?.({ phase: 'inspecting', checked, total, current_path: file.path });
    await delay(stepMs);

    // Copies: callers may mutate results, the mock data must stay pristine
    if ('rejection_reasons' in file) {
      rejected.push({ ...file });
    } else if (mockSkipCache.has(file.path)) {
      // Files remembered as "no size reduction" (recorded by the
      // compressFilesInPlace mock when a file skips) are excluded from
      // compressible and surfaced as rejections, like the backend skip cache
      rejected.push(cachedRejection(file));
    } else {
      compressible.push({ ...file });
    }
  }
  onProgress?.({ phase: 'inspecting', checked: total, total, current_path: candidates[total - 1].path });

  return { compressible, rejected, cancelled: false };
}
