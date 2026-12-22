---
name: create-pi-extension
description: Create or extend a Pi extension package in TypeScript with the standard layout (src/ split into commands, tools, events, ui, runtime, core; optional skills/ and agents/) and toolchain (pnpm, Biome formatter, oxlint with oxlint-tsgolint, Vitest). Use when scaffolding a new Pi extension or package, or when adding a tool, command, event handler, or UI to one.
---

# Create Pi Extension

Pi extension を、決まったディレクトリ構成とツールで作成・拡張する。

## 1. 先に読む

- [ディレクトリ構成](references/directory-structure.md)を全文読む。配置、依存方向、命名、テストの置き場所はこれに従う。
- Pi のドキュメントを読む。場所は system prompt の Pi documentation に示されたパスを使い、なければ <https://pi.dev/docs/latest/extensions> と <https://pi.dev/docs/latest/packages> を使う。
  - `docs/extensions.md`: API、event、tool 定義、「Available Imports」
  - `docs/packages.md`: manifest、「Declare dependencies」
  - 実装する種類に近い `examples/extensions/` の例
- 既存 package を拡張する場合は、その package の構成・設定・規約を優先する。以下の設定は、まだないものだけ追加する。

API 名、event 名、引数は記憶で書かず、読んだドキュメントで確認する。

## 2. 構成を決める

必要なディレクトリだけ作る。空の `commands/`、`events/`、`ui/`、`agents/`、`skills/` などは作らない。

```text
src/index.ts        登録の起点だけ
src/tools/ など     Pi との接点。薄い adapter にする
src/runtime/        Pi に依存する実行処理
src/core/           Pi に依存しないロジック
tests/              src の責務に合わせる
```

依存方向は `commands / tools / events / ui → runtime → core`。`core/` から Pi の package を import しない。

## 3. ツールを設定する

| 用途 | ツール |
| --- | --- |
| 言語 | TypeScript（Pi が直接読み込むため build しない） |
| パッケージマネージャ | pnpm |
| formatter | Biome（formatter だけを使う） |
| linter | oxlint + oxlint-tsgolint（type-aware） |
| テスト | Vitest |

バージョンは書き写さず、追加時点のものを入れる。

```bash
pnpm add -D typescript vitest @biomejs/biome oxlint oxlint-tsgolint @types/node
```

`package.json` の scripts:

```json
{
  "scripts": {
    "test": "vitest run",
    "lint": "oxlint --type-aware --deny-warnings",
    "lint:fix": "oxlint --type-aware --deny-warnings --fix",
    "typecheck": "tsc --noEmit",
    "format": "biome format --write .",
    "format:check": "biome format ."
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "Bundler",
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

`biome.json`（lint は oxlint が担当するので無効にする）:

```json
{
  "$schema": "./node_modules/@biomejs/biome/configuration_schema.json",
  "linter": { "enabled": false },
  "assist": { "enabled": false },
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "formatter": { "enabled": true, "indentStyle": "space" }
}
```

`.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["typescript", "unicorn", "oxc"],
  "categories": { "correctness": "warn" }
}
```

Vitest は既定で `tests/**/*.test.ts` を収集するため、必要になるまで `vitest.config.ts` は作らない。`.gitignore` に `node_modules/` を入れる。

## 4. Pi の dependency を宣言する

`docs/packages.md` の「Declare dependencies」と `docs/extensions.md` の「Available Imports」に従う。package 名と一覧はそこで確認し、この Skill の記述より優先する。

- Pi が提供する package（`@earendil-works/pi-coding-agent`、`typebox` など）は、実際に import するものだけを `peerDependencies` に `"*"` で書く。`dependencies` には入れない。
- 型検査とテストのため、同じ package を `devDependencies` にも入れる。`pnpm add -D <package>` で追加し、バージョンはインストール済みの Pi（`pi --version`）に合わせる。
- 実行時に必要なそれ以外の package は `dependencies` に入れる。`devDependencies` は `pi install` で入らない。
- manifest には `"type": "module"`、`"keywords": ["pi-package"]`、`pi.extensions`（`./src/index.ts`）を書く。Skill や Agent を同梱する場合だけ `pi.skills` などを加える。

## 5. 実装する

- ロジックは `core/` に置き、Vitest のテストを先に書く。`runtime/` は Pi の context などを fake にして検証する。`tools/` は schema と `runtime/` への委譲だけを確認する。
- `src/index.ts` には登録の呼び出しだけを書く。
- Skill が同じ処理を `scripts/` に別実装しない。機械的な処理は Extension に置く。

## 6. 確認する

```bash
pnpm format && pnpm lint && pnpm typecheck && pnpm test
```

linter の warning は 0 にする。source を修正して解消し、`--quiet`、一括の disable コメント、対象からの除外、rule の無効化で隠さない。誤検知で個別に抑止する場合は、その行に理由を書く。

そのうえで実際に Pi に読み込ませる。

```bash
pi -e ./src/index.ts
```

読み込み時の warning がないことと、追加した tool・command・event が動くことを確認する。確認できなかった範囲は報告する。
