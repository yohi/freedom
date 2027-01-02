import { basename } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// Rounded file durations from GitHub Actions run 53239818267, in seconds.
const integrationDurations: Readonly<Record<string, number>> = {
  "acceptance.test.ts": 140,
  "fetch-host.test.ts": 49,
  "gates.test.ts": 23,
  "v3-acceptance.test.ts": 130,
  "v3-documents.test.ts": 188,
  "v3-gates.test.ts": 43,
  "v3-murrue.test.ts": 47,
  "v3-observer.test.ts": 1,
  "v3-targeted.test.ts": 19,
  "v3-worktree-refusals.test.ts": 153,
  "v3-worktree.test.ts": 128,
};

class DurationBalancedSequencer extends BaseSequencer {
  override shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { count, index } = this.ctx.config.shard!;
    const shards = Array.from({ length: count }, () => ({
      seconds: 0,
      files: [] as TestSpecification[],
    }));
    const weightedFiles = files.map((file) => ({
      file,
      seconds: integrationDurations[basename(file.moduleId)] ?? 45,
    }));
    weightedFiles.sort((a, b) => b.seconds - a.seconds || a.file.moduleId.localeCompare(b.file.moduleId, "en"));

    for (const { file, seconds } of weightedFiles) {
      const lightest = shards.reduce(
        (best, shard) => shard.seconds < best.seconds ? shard : best,
        shards[0],
      );
      lightest.files.push(file);
      lightest.seconds += seconds;
    }
    return Promise.resolve(shards[index - 1].files);
  }
}

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Integration files build and pack `dist` and start Host processes; running files in parallel races on `dist`.
    fileParallelism: false,
    sequence: process.env.FREEDOM_INTEGRATION === "1" ? { sequencer: DurationBalancedSequencer } : undefined,
  },
});
