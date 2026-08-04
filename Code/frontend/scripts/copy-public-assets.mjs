import { copyFile, mkdir, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createConsoleLogger } from "../../proxy/backendAdapter/consoleLogger.js";

const sourceRoot = resolve("public");
const destinationRoot = resolve("dist");
const configuredConcurrency = Number(process.env.PUBLIC_COPY_CONCURRENCY ?? 32);
const concurrency = Math.max(
  1,
  Math.min(64, Number.isFinite(configuredConcurrency) ? configuredConcurrency : 32),
);
const logger = createConsoleLogger("frontend_build", "public_assets");

async function inventory(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolutePath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      await inventory(absolutePath, files);
    } else if (entry.isFile()) {
      files.push(absolutePath);
    }
  }
  return files;
}

async function parallelForEach(items, workerCount, operation) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(workerCount, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await operation(items[index], index);
    }
  }));
}

const startedAt = performance.now();
const files = await inventory(sourceRoot);
let copiedFiles = 0;

logger.info(
  "copy.started",
  "Public asset copying started.",
  {
    sourceRoot,
    destinationRoot,
    totalFiles: files.length,
    concurrency,
  },
);
await parallelForEach(files, concurrency, async (sourcePath) => {
  const relativePath = relative(sourceRoot, sourcePath);
  const destinationPath = resolve(destinationRoot, relativePath);
  await mkdir(dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
  copiedFiles += 1;
  if (copiedFiles % 1_000 === 0 || copiedFiles === files.length) {
    logger.info(
      "copy.progress",
      "Public asset copying is in progress.",
      {
        copiedFiles,
        totalFiles: files.length,
        progressPercent: Number(((copiedFiles / files.length) * 100).toFixed(1)),
      },
    );
  }
});

const elapsedSeconds = Number(((performance.now() - startedAt) / 1_000).toFixed(2));
logger.info(
  "copy.completed",
  "Public asset copying completed.",
  {
    copiedFiles,
    totalFiles: files.length,
    elapsedSeconds,
    concurrency,
  },
);
