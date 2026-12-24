#!/usr/bin/env node

/**
 * @file 本地发布脚本
 * @description 校验三处版本号与仓库状态，调用 htb ship 构建各平台产物，打 annotated tag 并用 gh 创建 GitHub Release。
 * @module scripts/release
 */

import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLATFORMS = [
  "win",
  "win-arm64",
  "win-portable",
  "win-arm64-portable",
  "linux",
  "linux-arm64",
  "mac",
  "mac-arm64",
  "mac-universal",
  "android",
  "ios",
  "web",
];
const APP_BUNDLE_PLATFORMS = new Set(["mac", "mac-arm64", "mac-universal", "ios"]);
const FLAGS = new Set([
  "--draft",
  "--prerelease",
  "--skip-build",
  "--dry-run",
  "--allow-branch",
]);

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function info(message) {
  console.log(`• ${message}`);
}

function printHelp() {
  console.log(`用法: yarn release <platform...> [选项]

平台: ${PLATFORMS.join(" ")}

选项:
  --draft         创建草稿 Release
  --prerelease    标记为预发布
  --skip-build    跳过 htb ship，复用 release/ 下现有产物
  --dry-run       只打印计划，不构建也不发布
  --allow-branch  允许在 main 之外的分支发布（跳过与远端的同步检查）
  -h, --help      显示本帮助

示例:
  yarn release win win-portable web
  yarn release mac-universal --draft
  yarn release win --skip-build
  yarn release win --dry-run`);
}

function git(args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (result.error) {
    fail(`无法执行 git：${result.error.message}`);
  }
  if (result.status !== 0) {
    if (allowFail) return null;
    fail(`git ${args.join(" ")} 失败：${(result.stderr || result.stdout || "").trim()}`);
  }
  return result.stdout.trim();
}

function gh(args, { allowFail = false } = {}) {
  const result = spawnSync("gh", args, { cwd: ROOT, encoding: "utf8" });
  if (result.error) {
    fail(`无法执行 gh，请先安装并登录 GitHub CLI：${result.error.message}`);
  }
  if (result.status !== 0) {
    if (allowFail) return null;
    fail(`gh ${args.join(" ")} 失败：${(result.stderr || result.stdout || "").trim()}`);
  }
  return result.stdout.trim();
}

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), "utf8"));
}

function cargoSection(toml, name) {
  return toml
    .split(/\n(?=\[)/)
    .find((section) => section.trimStart().startsWith(`[${name}]`));
}

function cargoPackage(toml) {
  const section = cargoSection(toml, "package");
  if (!section) return null;
  return {
    name: section.match(/^name\s*=\s*"([^"]+)"/m)?.[1] ?? null,
    version: section.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null,
  };
}

function cargoLockVersion(lock, packageName) {
  return lock
    .split(/\n(?=\[\[package\]\])/)
    .find((section) => section.includes(`name = "${packageName}"`))
    ?.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

function parseArgs(argv) {
  const platforms = [];
  const flags = new Set();
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    }
    if (arg.startsWith("--")) {
      if (!FLAGS.has(arg)) fail(`未知选项 ${arg}，用 --help 查看用法`);
      flags.add(arg);
    } else {
      platforms.push(arg);
    }
  }
  if (platforms.length === 0) {
    printHelp();
    fail("请至少指定一个平台");
  }
  const unknown = platforms.filter((platform) => !PLATFORMS.includes(platform));
  if (unknown.length > 0) {
    fail(`未知平台 ${unknown.join("、")}，可用平台：${PLATFORMS.join(" ")}`);
  }
  return { platforms: [...new Set(platforms)], flags };
}

function checkVersions() {
  const pkg = readJson("package.json");
  const tauri = readJson("src-tauri/tauri.conf.json");
  const version = pkg.version;
  if (!version) fail("package.json 缺少 version");

  const cargoToml = fs.readFileSync(path.join(ROOT, "src-tauri/Cargo.toml"), "utf8");
  const cargo = cargoPackage(cargoToml);
  if (!cargo?.name || !cargo.version) fail("src-tauri/Cargo.toml 的 [package] 缺少 name 或 version");

  const lock = fs.readFileSync(path.join(ROOT, "src-tauri/Cargo.lock"), "utf8");
  const lockVersion = cargoLockVersion(lock, cargo.name);

  const mismatches = [];
  if (tauri.version !== version) {
    mismatches.push(`src-tauri/tauri.conf.json: ${tauri.version}`);
  }
  if (cargo.version !== version) {
    mismatches.push(`src-tauri/Cargo.toml: ${cargo.version}`);
  }
  if (lockVersion !== version) {
    mismatches.push(`src-tauri/Cargo.lock: ${lockVersion ?? "未找到 " + cargo.name}`);
  }
  if (mismatches.length > 0) {
    fail(
      `版本号不一致，应以 package.json 的 ${version} 为准：\n  ${mismatches.join(
        "\n  ",
      )}\n\n修改后执行 cargo check --manifest-path src-tauri/Cargo.toml 同步 Cargo.lock，再提交`,
    );
  }

  return {
    version,
    productName: tauri.productName || pkg.name,
    tag: `v${version}`,
  };
}

function checkGitState(flags, tag) {
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main" && !flags.has("--allow-branch")) {
    fail(`当前分支是 ${branch}，请切回 main，或加 --allow-branch 跳过该检查`);
  }

  const dirty = git(["status", "--porcelain"]);
  if (dirty) {
    fail(`工作区不干净，请先提交或清理：\n${dirty}`);
  }

  if (branch === "main") {
    const fetched = spawnSync("git", ["fetch", "--quiet", "--tags", "origin", branch], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (fetched.status !== 0) {
      fail(`git fetch origin ${branch} 失败：${(fetched.stderr || "").trim()}`);
    }
    const head = git(["rev-parse", "HEAD"]);
    const remoteHead = git(["rev-parse", `origin/${branch}`], { allowFail: true });
    if (remoteHead !== head) {
      fail(`HEAD 与 origin/${branch} 不一致，请先 git push origin ${branch}`);
    }
  }

  const head = git(["rev-parse", "HEAD"]);
  const localTagCommit = git(["rev-list", "-n", "1", tag], { allowFail: true });
  if (localTagCommit && localTagCommit !== head) {
    fail(`本地 tag ${tag} 已存在，但指向 ${localTagCommit.slice(0, 7)} 而不是 HEAD`);
  }
  return { head, tagExists: Boolean(localTagCommit) };
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function findAppBundles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    if (entry.name.endsWith(".app")) {
      out.push(full);
    } else {
      findAppBundles(full, out);
    }
  }
  return out;
}

function assetName(platform, base, version, productName) {
  if (base.includes(version)) return base;
  switch (platform) {
    case "win-portable":
      return base.toLowerCase().endsWith(".exe")
        ? `${productName}_${version}_win-x64-portable.exe`
        : `${productName}_${version}_win-x64-portable_${base}`;
    case "win-arm64-portable":
      return base.toLowerCase().endsWith(".exe")
        ? `${productName}_${version}_win-arm64-portable.exe`
        : `${productName}_${version}_win-arm64-portable_${base}`;
    case "linux":
      return `${productName}_${version}_linux-x64`;
    case "linux-arm64":
      return `${productName}_${version}_linux-arm64`;
    case "android":
      return `${productName}_${version}_android${path.extname(base)}`;
    default:
      return `${productName}_${version}_${platform}_${base}`;
  }
}

function planAssets(platforms, version, productName) {
  const plan = [];
  for (const platform of platforms) {
    const dir = path.join(ROOT, "release", platform);
    if (!fs.existsSync(dir)) {
      fail(`找不到 release/${platform}，构建是否成功？`);
    }

    if (platform === "web") {
      const dist = path.join(dir, "dist");
      if (!fs.existsSync(dist)) fail("找不到 release/web/dist");
      plan.push({
        platform,
        kind: "zip-contents",
        src: dist,
        name: `${productName}_${version}_web.zip`,
      });
      continue;
    }

    if (APP_BUNDLE_PLATFORMS.has(platform)) {
      const apps = findAppBundles(dir);
      if (apps.length === 0) fail(`release/${platform} 下没有 .app`);
      apps.forEach((app, index) => {
        plan.push({
          platform,
          kind: "zip-parent",
          src: app,
          name: `${productName}_${version}_${platform}${
            index === 0 ? "" : `-${index + 1}`
          }.zip`,
        });
      });
      continue;
    }

    const files = walkFiles(dir);
    if (files.length === 0) fail(`release/${platform} 为空`);
    for (const file of files) {
      plan.push({
        platform,
        kind: "file",
        src: file,
        name: assetName(platform, path.basename(file), version, productName),
      });
    }
  }

  const used = new Set();
  for (const asset of plan) {
    if (used.has(asset.name)) {
      const ext = path.extname(asset.name);
      const stem = ext ? asset.name.slice(0, -ext.length) : asset.name;
      let index = 2;
      while (used.has(`${stem}-${index}${ext}`)) index++;
      asset.name = `${stem}-${index}${ext}`;
    }
    used.add(asset.name);
  }
  return plan;
}

function zipDirectory(src, dest, keepParent) {
  let result;
  if (process.platform === "darwin") {
    const args = ["-c", "-k", "--norsrc", "--noextattr"];
    if (keepParent) args.push("--keepParent");
    args.push(src, dest);
    result = spawnSync("ditto", args, { cwd: ROOT, encoding: "utf8" });
  } else if (process.platform === "win32") {
    const cwd = keepParent ? path.dirname(src) : src;
    const source = keepParent ? path.basename(src) : "*";
    result = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Compress-Archive -Path '${source}' -DestinationPath '${dest}' -Force`,
      ],
      { cwd, encoding: "utf8" },
    );
  } else {
    const cwd = keepParent ? path.dirname(src) : src;
    const target = keepParent ? path.basename(src) : ".";
    result = spawnSync("zip", ["-qr", dest, target], { cwd, encoding: "utf8" });
  }
  if (result.status !== 0) {
    fail(`打包 ${path.relative(ROOT, src)} 失败：${(result.stderr || "").trim()}`);
  }
}

function materialize(plan) {
  const stage = path.join(ROOT, "release", "assets");
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });

  return plan.map((asset) => {
    const dest = path.join(stage, asset.name);
    if (asset.kind === "file") {
      fs.copyFileSync(asset.src, dest);
    } else {
      zipDirectory(asset.src, dest, asset.kind === "zip-parent");
    }
    return dest;
  });
}

function build(platforms) {
  info(`构建 ${platforms.join(" ")}：yarn ship ${platforms.join(" ")} --no-tui`);
  const result = spawnSync("yarn", ["ship", ...platforms, "--no-tui"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.error) fail(`无法执行 yarn：${result.error.message}`);
  if (result.status !== 0) fail(`htb ship 失败（退出码 ${result.status}）`);
}

function publish({ tag, tagExists, assets, flags }) {
  if (!tagExists) {
    info(`创建 annotated tag ${tag}`);
    git(["tag", "-a", tag, "-m", `Release ${tag}`]);
  }

  const remoteTag = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
  if (remoteTag) {
    info(`远端已有 tag ${tag}，跳过推送`);
  } else {
    info(`推送 tag ${tag}`);
    git(["push", "origin", tag]);
  }

  const existing = gh(
    ["api", `repos/{owner}/{repo}/releases/tags/${tag}`, "--jq", ".html_url"],
    { allowFail: true },
  );
  if (existing) {
    info(`Release ${tag} 已存在，上传产物`);
    gh(["release", "upload", tag, ...assets, "--clobber"]);
    console.log(`\n✓ ${existing}`);
    return;
  }

  const args = [
    "release",
    "create",
    tag,
    "--title",
    tag,
    "--generate-notes",
    "--verify-tag",
  ];
  if (flags.has("--draft")) args.push("--draft");
  if (flags.has("--prerelease")) args.push("--prerelease");
  args.push(...assets);

  info(`创建 Release ${tag}`);
  console.log(`\n✓ ${gh(args)}`);
}

function main() {
  const { platforms, flags } = parseArgs(process.argv.slice(2));
  const { version, productName, tag } = checkVersions();
  const { tagExists } = checkGitState(flags, tag);
  const dryRun = flags.has("--dry-run");

  if (!dryRun) {
    const ghCheck = spawnSync("gh", ["--version"], { encoding: "utf8" });
    if (ghCheck.status !== 0) fail("未找到 gh，请先安装并登录 GitHub CLI");
  }

  if (!flags.has("--skip-build") && !dryRun) {
    build(platforms);
  } else if (flags.has("--skip-build")) {
    info("跳过构建，使用 release/ 下现有产物");
  }

  const hasArtifacts = platforms.every((platform) =>
    fs.existsSync(path.join(ROOT, "release", platform)),
  );
  const plan = hasArtifacts ? planAssets(platforms, version, productName) : [];

  if (dryRun) {
    console.log("\n计划：");
    console.log(
      `  构建: ${flags.has("--skip-build") ? "跳过" : `yarn ship ${platforms.join(" ")} --no-tui`}`,
    );
    console.log(`  tag:  ${tagExists ? `复用 ${tag}` : `创建 ${tag}`}`);
    console.log(`  发布: gh release create ${tag} --generate-notes`);
    if (plan.length > 0) {
      console.log("  产物:");
      for (const asset of plan) {
        console.log(`    ${asset.name}  ←  ${path.relative(ROOT, asset.src)}`);
      }
    } else {
      console.log("  产物: release/ 不完整，构建后才能列出");
    }
    return;
  }

  if (plan.length === 0) {
    fail(`release/ 下缺少 ${platforms.join("、")} 的产物`);
  }

  const assets = materialize(plan);
  info(`暂存 ${assets.length} 个产物到 release/assets/`);
  publish({ tag, tagExists, assets, flags });
}

main();
