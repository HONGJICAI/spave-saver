<script lang="ts">
  import type { CompressScanProgress } from "$lib/api";

  type Props = {
    /** Latest update from the backend; null until the first one arrives */
    progress: CompressScanProgress | null;
    /** A cancel was requested and the scan has not stopped yet */
    cancelling: boolean;
    onCancel: () => void;
  };

  let { progress, cancelling, onCancel }: Props = $props();

  let title = $derived(
    cancelling
      ? "Stopping scan…"
      : progress === null
        ? "Starting scan…"
        : progress.phase === "discovering"
          ? "Finding files…"
          : "Checking files…"
  );

  let detail = $derived.by(() => {
    if (progress === null) return "";
    if (progress.phase === "discovering") {
      const n = progress.files_found;
      return `${n.toLocaleString()} file${n === 1 ? "" : "s"} found`;
    }
    return `${progress.checked.toLocaleString()} / ${progress.total.toLocaleString()}`;
  });

  // Only the inspecting phase knows its total; discovering shows an
  // indeterminate bar instead of a made-up percentage
  let percent = $derived(
    progress?.phase === "inspecting"
      ? progress.total === 0
        ? 100
        : Math.min(100, Math.round((progress.checked / progress.total) * 100))
      : null
  );

  let currentPath = $derived(progress?.current_path ?? "");
</script>

<div class="py-12 max-w-xl mx-auto" role="status" aria-live="polite">
  <div class="flex items-baseline justify-between gap-4 mb-2">
    <h3 class="text-lg font-semibold text-gray-900">{title}</h3>
    <span class="text-sm text-gray-600 tabular-nums whitespace-nowrap" data-testid="scan-progress-detail">
      {detail}{#if percent !== null}&nbsp;({percent}%){/if}
    </span>
  </div>

  <div
    class="h-2 w-full bg-gray-200 rounded-full overflow-hidden"
    role="progressbar"
    aria-label="Scan progress"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={percent ?? undefined}
  >
    {#if percent !== null}
      <div class="h-full bg-green-600 rounded-full transition-[width] duration-150" style="width: {percent}%"></div>
    {:else}
      <div class="h-full w-full bg-green-500 rounded-full animate-pulse"></div>
    {/if}
  </div>

  <!-- Direction rtl keeps the end of a long path (the file name) visible -->
  <p
    class="mt-2 text-xs text-gray-500 truncate text-left"
    style="direction: rtl"
    title={currentPath}
  >
    <bdi>{currentPath || " "}</bdi>
  </p>

  <div class="mt-6 text-center">
    <button
      onclick={onCancel}
      disabled={cancelling}
      class="px-5 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {cancelling ? "Cancelling…" : "Cancel"}
    </button>
  </div>
</div>
