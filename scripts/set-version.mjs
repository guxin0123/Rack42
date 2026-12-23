#!/usr/bin/env node
/**
 * 统一修改项目版本号。
 *
 * 用法：
 *   node scripts/set-version.mjs 1.2.0      # 指定版本
 *   node scripts/set-version.mjs patch      # 1.1.0 -> 1.1.1
 *   node scripts/set-version.mjs minor      # 1.1.0 -> 1.2.0
 *   node scripts/set-version.mjs major      # 1.1.0 -> 2.0.0
 *   node scripts/set-version.mjs            # 交互式输入（回车默认 patch）
 *
 * 以 package.json 的 version 为基准，同步以下文件：
 *   - package.json
 *   - src-tauri/tauri.conf.json
 *   - src-tauri/Cargo.toml（[package] 段）
 *   - src-tauri/Cargo.lock（rack42 自身条目）
 *
 * 前端界面通过 vite.config.ts 注入的 __APP_VERSION__ 读取 package.json 版本，无需再手工同步。
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = {
  pkg: path.join(root, 'package.json'),
  tauriConf: path.join(root, 'src-tauri', 'tauri.conf.json'),
  cargoToml: path.join(root, 'src-tauri', 'Cargo.toml'),
  cargoLock: path.join(root, 'src-tauri', 'Cargo.lock'),
}

const readJsonVersion = async (file) => JSON.parse(await readFile(file, 'utf8')).version

const current = await readJsonVersion(files.pkg)

let input = (process.argv[2] ?? '').trim()
if (!input) {
  // 未传参数：交互式询问（非终端环境则直接提示用法）
  if (!process.stdin.isTTY) {
    console.error('用法：node scripts/set-version.mjs <x.y.z | patch | minor | major>')
    process.exit(1)
  }
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log(`当前版本：${current}`)
  const answer = await rl.question('输入新版本号，或 patch / minor / major（直接回车 = patch）：')
  rl.close()
  input = answer.trim() || 'patch'
}

const bump = (version, kind) => {
  const parts = version.split('.').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`当前版本号不是合法语义化版本：${version}`)
  }
  const [major, minor, patch] = parts
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  return `${major + 1}.0.0`
}

let next
if (['patch', 'minor', 'major'].includes(input)) {
  next = bump(current, input)
} else {
  next = input.replace(/^v/, '')
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(next)) {
    console.error(`版本号格式不合法：${input}（应为 x.y.z）`)
    process.exit(1)
  }
}

/** 只替换第一个匹配，匹配不到则报错，避免静默漏改 */
const replaceOnce = (content, pattern, replacement, label) => {
  if (!pattern.test(content)) {
    throw new Error(`未找到需要替换的版本号：${label}`)
  }
  return content.replace(pattern, replacement)
}

const updateFile = async (file, transform) => {
  const content = await readFile(file, 'utf8')
  const updated = transform(content)
  if (updated !== content) {
    await writeFile(file, updated, 'utf8')
  }
  return path.relative(root, file)
}

const touched = []

// package.json：整体重写以保持缩进一致
if (current !== next) {
  touched.push(
    await updateFile(files.pkg, (content) => {
      const json = JSON.parse(content)
      json.version = next
      return `${JSON.stringify(json, null, 2)}\n`
    }),
  )
}

// tauri.conf.json：保留原格式，只改顶层 version 字段
touched.push(
  await updateFile(files.tauriConf, (content) =>
    replaceOnce(content, /("version"\s*:\s*")[^"]+(")/, `$1${next}$2`, 'src-tauri/tauri.conf.json'),
  ),
)

// Cargo.toml：[package] 段的 version
touched.push(
  await updateFile(files.cargoToml, (content) =>
    replaceOnce(content, /^version\s*=\s*"[^"]+"/m, `version = "${next}"`, 'src-tauri/Cargo.toml'),
  ),
)

// Cargo.lock：rack42 包自身的 version
touched.push(
  await updateFile(files.cargoLock, (content) =>
    replaceOnce(
      content,
      /(name = "rack42"\r?\nversion = ")[^"]+(")/,
      `$1${next}$2`,
      'src-tauri/Cargo.lock',
    ),
  ),
)

// 界面版本号由 vite.config.ts 注入 __APP_VERSION__，无需改前端文件

console.log(`版本号：${current} -> ${next}`)
for (const file of touched) {
  console.log(`  已同步 ${file}`)
}
