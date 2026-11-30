#!/usr/bin/env node

/**
 * @file solver 许可证头检查
 * @description 扫描 solver/src 与 solver/tests 下的 .cpp/.h 文件，验证包含 SPDX-License-Identifier: MIT。
 * @module scripts/ci/check-solver-license
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.PARALLEL_ROOT || path.resolve(__dirname, "../..");
const SCAN_DIRS = ["solver/src", "solver/tests"].map((dir) =>
  path.join(ROOT, dir),
);
const TAG = "SPDX-License-Identifier: MIT";

let checked = 0;
const missing = [];

/**
 * 递归收集所有 .cpp 和 .h 文件
 * @param {string} dir
 * @returns {string[]}
 */
function collectSources(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSources(full));
    } else if (entry.name.endsWith(".cpp") || entry.name.endsWith(".h")) {
      files.push(full);
    }
  }
  return files;
}

for (const dir of SCAN_DIRS) {
  for (const file of collectSources(dir)) {
    checked++;
    const content = fs.readFileSync(file, "utf-8");
    if (!content.includes(TAG)) {
      missing.push(path.relative(ROOT, file));
    }
  }
}

if (missing.length > 0) {
  console.error(
    `\n✗ solver 许可证头检查失败 — ${missing.length}/${checked} 个文件缺少 ${TAG}:\n`,
  );
  for (const file of missing) {
    console.error(`  ${file}`);
  }
  process.exit(1);
} else {
  console.log(
    `✓ solver 许可证头检查通过 — ${checked} 个文件均含 SPDX-License-Identifier: MIT`,
  );
}
