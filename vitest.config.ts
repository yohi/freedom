import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Integration files build and pack `dist` and start Host processes; running files in parallel races on `dist`.
    fileParallelism: false,
  },
});
