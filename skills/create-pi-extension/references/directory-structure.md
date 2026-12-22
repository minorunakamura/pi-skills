# Pi Extension + Skill + Agent 推奨ディレクトリ構成

Pi package として **Extension と Skill を配布し、`pi-subagents` などの Agent runtime を併用して Agent 定義も同一パッケージから配布する**ことを前提にした推奨構成です。

基本方針は次のとおりです。

- Extension の TypeScript 実装は `src/`
- Skill は package 直下の `skills/`
- Agent 定義は package 直下の `agents/`
- Extension 側では、Pi との接点・Pi 依存実行・Pi 非依存ロジックを分離する
- Skill はそれぞれ独立したディレクトリを持ち、必須の `SKILL.md` と必要な補助ファイルをまとめる
- Agent は Markdown の定義ファイルとして、prompt・tools・model・capability / boundary などを記述する
- Extension / Skill は Pi の `package.json` manifest、Agent は利用する Agent runtime の manifest から明示的に登録する

---

## 推奨ディレクトリ構成

```text
pi-my-package/
├── src/
│   ├── index.ts
│   │
│   ├── commands/
│   │   ├── index.ts
│   │   └── <command-name>.ts
│   │
│   ├── tools/
│   │   ├── index.ts
│   │   └── <tool-name>.ts
│   │
│   ├── events/
│   │   ├── index.ts
│   │   └── <event-or-responsibility>.ts
│   │
│   ├── ui/
│   │   ├── index.ts
│   │   └── <view-or-component>.ts
│   │
│   ├── runtime/
│   │   └── <pi-dependent-execution>.ts
│   │
│   ├── core/
│   │   └── <domain-concept>.ts
│   │
│   └── types.ts
│
├── agents/
│   ├── scout.md
│   ├── researcher.md
│   └── reviewer.md
│
├── skills/
│   ├── pi-my-skill/
│   │   ├── SKILL.md
│   │   ├── scripts/
│   │   │   └── ...
│   │   ├── references/
│   │   │   └── ...
│   │   └── assets/
│   │       └── ...
│   │
│   └── pi-another-skill/
│       ├── SKILL.md
│       └── ...
│
├── tests/
│   ├── core/
│   ├── runtime/
│   ├── tools/
│   ├── commands/
│   ├── agents/
│   └── skills/
│
├── docs/
│   └── ...
│
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
├── README.md
└── LICENSE
```

`skills/<skill-name>/` 内の `scripts/`, `references/`, `assets/` は必要な場合だけ作成します。

---

## 全体の責務

```text
                              Pi package
                                  │
             ┌────────────────────┼────────────────────┐
             │                    │                    │
         Extension              Skills               Agents
             │                    │                    │
          src/                 skills/              agents/
             │                    │                    │
             │                 SKILL.md           *.md definitions
             │              references/       prompt / tools / model
             │                scripts/        capability / boundary
             │                 assets/
             │
      ┌──────┴────────┐
      │               │
Pi integration     Execution
      │               │
      ▼               ▼
 commands/         runtime/
 tools/                │
 events/               ▼
 ui/                 core/
```

Extension・Skill・Agent は同じ package に含めますが、ソースコード上は別の責務として扱います。

---

# Extension 側

## 依存方向

Extension 側の基本的な依存方向は次のとおりです。

```text
src/index.ts
    │
    ├── commands/
    ├── tools/
    ├── events/
    └── ui/
          │
          ▼
       runtime/
          │
          ▼
        core/
```

重要なのは次の境界です。

```text
commands / tools / events / ui
             │
             ▼
          runtime
             │
             ▼
           core
```

- `commands/`, `tools/`, `events/`, `ui/`
  - Pi との接点
- `runtime/`
  - Pi API、context、session、agent などに依存する実行処理
- `core/`
  - Pi に依存しない純粋なロジック

---

## `src/index.ts`

Extension のエントリポイントです。

できるだけ薄く保ち、登録処理の起点だけを担当させます。

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerCommands } from "./commands";
import { registerEvents } from "./events";
import { registerTools } from "./tools";

export default function extension(pi: ExtensionAPI) {
  registerCommands(pi);
  registerTools(pi);
  registerEvents(pi);
}
```

実際の処理を `src/index.ts` に書き込まないようにします。

---

## `commands/`

`pi.registerCommand()` による Command 登録を担当します。

原則として **1 command = 1ファイル** とします。

```text
commands/
├── index.ts
├── research.ts
├── status.ts
└── clear-cache.ts
```

対応例:

```text
/research     -> research.ts
/status       -> status.ts
/clear-cache  -> clear-cache.ts
```

ファイル名は `register-research-command.ts` のように冗長にせず、ディレクトリとの組み合わせで意味が分かる名前にします。

`commands/index.ts` は登録処理をまとめます。

```ts
export function registerCommands(pi: ExtensionAPI) {
  registerResearchCommand(pi);
  registerStatusCommand(pi);
}
```

Command handler 内には大きな実処理を書かず、必要に応じて `runtime/` を呼び出します。

---

## `tools/`

`pi.registerTool()` による Tool 登録を担当します。

原則として **1 tool = 1ファイル** とします。

```text
tools/
├── index.ts
├── research.ts
├── inspect.ts
└── search-code.ts
```

Tool ファイルには主に次を置きます。

- tool name
- description
- input schema
- 薄い `execute()` adapter

例:

```ts
export function registerResearchTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "my_research",
    parameters: ...,

    async execute(args, ctx) {
      return runResearch(args, ctx);
    },
  });
}
```

実際の処理は `runtime/` に委譲します。

```text
tools/research.ts
        │
        ▼
runtime/run-research.ts
```

---

## `events/`

`pi.on()` などによるイベント登録を担当します。

イベント自体が責務の場合はイベント名で分けます。

```text
events/
├── index.ts
├── session-start.ts
├── session-shutdown.ts
└── tool-call.ts
```

イベントを利用して別の責務を実現する場合は、責務名で分けても構いません。

```text
events/
├── persist-session-state.ts
├── cleanup-runtime.ts
└── track-tool-usage.ts
```

判断基準:

```text
イベント自体が責務
    -> session-start.ts

イベントを使って別の責務を実現
    -> persist-session-state.ts
```

イベント handler に複雑な実処理を持たせる場合は、`runtime/` に委譲します。

---

## `ui/`

Pi の TUI、表示、renderer、状態表示などを担当します。

表示単位で分けます。

```text
ui/
├── index.ts
├── research-status.ts
├── progress-view.ts
├── result-view.ts
└── error-view.ts
```

最初はフラットな構成を基本とします。

UI が大きくなった場合のみ、必要に応じて階層化します。

```text
ui/
├── views/
│   ├── research-status.ts
│   └── result.ts
├── renderers/
│   ├── markdown.ts
│   └── error.ts
└── index.ts
```

必要になる前から `views/`, `renderers/`, `components/` を細かく作りすぎないようにします。

---

## `runtime/`

**Pi に依存する実際の実行処理**を置きます。

```text
runtime/
├── run-research.ts
├── run-researcher.ts
├── load-session.ts
└── persist-session.ts
```

ここでは、たとえば次のような Pi 依存要素を使用して構いません。

- `ExtensionAPI`
- `ExtensionContext`
- context
- session
- agent
- Pi runtime
- Pi が提供する状態やサービス

`commands/`, `tools/`, `events/` などから呼び出すユースケース単位で分けます。

例:

```text
tools/research.ts
        │
        ▼
runtime/run-research.ts
        │
        ▼
core/research-request.ts
core/research-result.ts
```

`runtime/` は「Pi adapter」ではなく、**Pi を利用して実際のユースケースを実行する層**として扱います。

---

## `core/`

**Pi に依存しないロジック**を置きます。

機能・概念単位で分けます。

```text
core/
├── research-request.ts
├── research-result.ts
├── research-plan.ts
├── validation.ts
├── errors.ts
└── constants.ts
```

対象例:

- 入力値の検証
- リクエストの組み立て
- 結果の変換
- 状態判定
- ドメインモデル
- エラー定義
- 定数
- Pi 非依存のユーティリティ

理想的には、`core/` から次のような import が出ない状態にします。

```ts
import ... from "@earendil-works/pi-coding-agent";
```

---

## `types.ts`

Extension 全体で共有する小規模な型を置きます。

ただし、すべての型を機械的に `types.ts` に集約する必要はありません。

特定機能にしか使わない型は、その機能のファイルまたは近いモジュールに置きます。

例えば `ResearchRequest` が `core/research-request.ts` の中心概念であれば、そのファイル内に型を置いて構いません。

`types.ts` は本当に複数層・複数機能から共有される型に限定します。

---

# Agent 側

## `agents/`

同じ Pi package から配布する Agent 定義は、package 直下の `agents/` に置きます。

```text
agents/
├── scout.md
├── researcher.md
├── reviewer.md
└── ...
```

Agent は TypeScript 実装ではなく、**Agent の役割・system prompt・利用可能な tool・model・capability / boundary などを宣言する定義ファイル**として扱います。

`src/agents/` には置かず、`skills/` と同様に package の宣言的リソースとして分離します。

---

## Agent 定義ファイル

Agent ごとに Markdown ファイルを1つ持たせる構成を基本とします。

```text
agents/
├── scout.md
├── researcher.md
└── code-reviewer.md
```

例:

```md
---
name: researcher
description: Research external sources and return evidence.
tools: read, grep, find, ls
---

# Researcher

You research the requested topic and return concise evidence.
```

Frontmatter の具体的な項目は利用する Agent runtime / package の仕様に合わせます。

Agent 定義には主に次を置きます。

- Agent の役割
- system prompt / operating instructions
- 利用可能な tools
- 使用 model や reasoning 設定
- capability
- boundary / 禁止事項
- 入出力上の契約

---

## `agents/` と `runtime/` の境界

`agents/` は **Agent そのものの宣言**、`src/runtime/` は **Agent を利用して実際のユースケースを実行するコード**です。

```text
agents/researcher.md
        │
        │ Agent definition
        ▼
src/runtime/run-researcher.ts
        │
        │ Pi / subagent runtime を利用して実行
        ▼
src/core/...
```

例えば次のように分けます。

```text
agents/researcher.md
    -> researcher の role / prompt / tools / boundary

src/runtime/run-researcher.ts
    -> researcher を起動し、context / session / state を渡して結果を処理
```

Agent 実行に必要な TypeScript ロジックを `agents/` に置かず、`runtime/` へ寄せます。

---

## Agent と Skill の違い

Agent と Skill は似ていますが、責務を分けます。

```text
Agent
  -> 誰が実行するか
  -> role / prompt / tools / capability / boundary

Skill
  -> 何をどう実行するか
  -> workflow / 手順 / 判断基準 / Tool の使い分け
```

Agent が Skill を利用する構成も自然です。

```text
agents/researcher.md
        │
        │ Skill の手順に従う
        ▼
skills/pi-research/SKILL.md
        │
        │ Extension Tool を利用
        ▼
src/tools/research.ts
        │
        ▼
src/runtime/run-research.ts
```

Agent と Skill の内容を重複させず、Agent には役割・権限・境界、Skill には再利用可能な実行手順を置くことを基本とします。

---

# Skill 側

## `skills/`

同じ Pi package から配布する Skill は、package 直下の `skills/` に置きます。

```text
skills/
├── pi-my-skill/
│   ├── SKILL.md
│   ├── scripts/
│   ├── references/
│   └── assets/
│
└── pi-another-skill/
    ├── SKILL.md
    └── ...
```

Pi は `skills/` 以下から `SKILL.md` を持つディレクトリを再帰的に検出できます。

1 Skill ごとに独立したディレクトリを持たせる構成を基本とします。

---

## Skill ディレクトリ

Skill の基本構成は次です。

```text
skills/pi-my-skill/
├── SKILL.md
├── scripts/
│   └── ...
├── references/
│   └── ...
└── assets/
    └── ...
```

### `SKILL.md`

Skill の必須ファイルです。

Frontmatter と、Agent が実行時に読む手順を記述します。

例:

```md
---
name: pi-my-skill
description: Performs ... Use when ...
---

# Pi My Skill

## Workflow

1. ...
2. ...
3. ...
```

Skill 名は lowercase、数字、hyphen を基本とします。

独自で作成する Pi Skill / Extension の命名規則として `pi-` prefix を採用する場合は、Skill ディレクトリと `name` の両方を合わせるのが分かりやすい構成です。

```text
skills/pi-my-skill/SKILL.md
```

```yaml
name: pi-my-skill
```

---

## `scripts/`

Skill から必要に応じて呼び出す補助スクリプトを置きます。

```text
scripts/
├── collect-context.ts
├── validate-result.ts
└── ...
```

または:

```text
scripts/
├── collect-context.sh
└── ...
```

Skill の説明だけで十分な場合は作成しません。

Extension の実行ロジックを重複して Skill の `scripts/` に実装しないことが重要です。

Extension が Tool として提供している機能は、Skill 側ではその Tool の利用手順を指示する構成を優先します。

---

## `references/`

Skill の `SKILL.md` に常時含める必要がない、詳細な参照情報を置きます。

```text
references/
├── workflow.md
├── terminology.md
├── examples.md
└── api-reference.md
```

用途例:

- 詳細仕様
- 長い手順
- API reference
- 判断基準
- 用語集
- examples
- チェックリスト

`SKILL.md` を肥大化させず、必要になった情報だけ読み込めるようにします。

---

## `assets/`

Skill が利用するテンプレートや静的リソースを置きます。

```text
assets/
├── report-template.md
├── config-template.json
└── ...
```

用途例:

- 出力テンプレート
- 設定テンプレート
- サンプルデータ
- 固定フォーマット

単なる詳細説明は `assets/` ではなく `references/` に置きます。

---

# Extension・Skill・Agent の関係

Extension・Skill・Agent を一緒に配布する場合でも、同じ責務や処理を複数箇所へ重複させないようにします。

推奨する役割分担は次のとおりです。

```text
Agent
  │
  │ role / tools / capability / boundary
  ▼
Skill
  │
  │ 「いつ・なぜ・どう使うか」を指示
  ▼
Extension Tool / Command
  │
  │ Pi と統合された実行機能
  ▼
runtime/
  │
  ▼
core/
```

例えば:

```text
skills/pi-research/SKILL.md
        │
        │ my_research Tool を使用するよう指示
        ▼
src/tools/research.ts
        │
        ▼
src/runtime/run-research.ts
        │
        ▼
src/core/...
```

### Agent に置くもの

- Agent の role / system prompt
- tools / model 設定
- capability / boundary
- 入出力上の契約
- Agent 固有の実行上の制約

### Skill に置くもの

- Agent の判断手順
- ワークフロー
- Tool の使い分け
- 実行条件
- 禁止事項
- 参照資料
- 必要に応じた補助 scripts

### Extension に置くもの

- Pi API との統合
- Tool / Command / Event の実装
- UI
- session/context を使う処理
- 機械的に実行すべきロジック

### 重複させないもの

次のような実装は避けます。

```text
src/runtime/run-research.ts
```

と

```text
skills/pi-research/scripts/run-research.ts
```

に同じ処理を別実装する構成です。

共通の機械処理が必要なら Extension 側へ寄せ、Skill はその機能をどう利用するかを記述します。

---

# `package.json`

Extension・Skill・Agent を同じ Pi package から配布する場合は、それぞれを package manifest から明示します。

```json
{
  "name": "pi-my-package",
  "version": "0.1.0",
  "type": "module",
  "keywords": [
    "pi-package"
  ],
  "pi": {
    "extensions": [
      "./src/index.ts"
    ],
    "skills": [
      "./skills"
    ],
    "subagents": {
      "agents": [
        "./agents"
      ]
    }
  },
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "typebox": "*"
  },
  "devDependencies": {
    "@earendil-works/pi-coding-agent": "^0.0.0",
    "typebox": "^0.0.0",
    "typescript": "^0.0.0",
    "vitest": "^0.0.0"
  }
}
```

実際のバージョンは開発時点で使用するバージョンに置き換えます。

Pi が提供する core package を Extension から import する場合は、Pi package としての runtime では host 側のものを利用できるよう、`peerDependencies` に `"*"` を指定する構成が基本です。

開発・テスト時に使用する具体的なバージョンは `devDependencies` に入れます。

Agent の manifest key は利用する Agent runtime / package の仕様に合わせます。

`pi-subagents` を使用する場合は、package 側の Agent directory として `./agents` を公開する構成にします。


Extension 実行時に必要な一般のサードパーティ package は `dependencies` に置きます。

例:

```json
{
  "dependencies": {
    "yaml": "^2.0.0"
  }
}
```

---

# `tests/`

テストはソース側の責務に合わせて整理します。

```text
tests/
├── core/
├── runtime/
├── tools/
├── commands/
├── agents/
└── skills/
```

## `tests/core/`

Pi に依存しないロジックの unit test を置きます。

最もテストしやすく、テスト量も多くなりやすい領域です。

## `tests/runtime/`

Pi context、session、agent などを mock / fake して runtime 処理を検証します。

## `tests/tools/`

Tool schema、引数の受け渡し、runtime への delegation などを検証します。

Tool の内部ロジックをここで重複して詳細テストするのではなく、主なロジックは `core/` / `runtime/` のテストで確認します。

## `tests/commands/`

Command 登録や入力処理が複雑な場合に設けます。

単純な Command しかない場合は無理に作る必要はありません。

## `tests/agents/`

必要に応じて Agent 定義の静的検証を置きます。

例:

- Agent 定義ファイルが存在する
- frontmatter が有効
- `name` / `description` など必須項目が存在する
- 宣言している Tool 名が実際の Tool / runtime と一致する
- capability / boundary の宣言が期待どおりである
- Agent が参照する Skill や補助ファイルが存在する

Agent prompt の文章そのものを unit test 化しすぎる必要はありません。

## `tests/skills/`

必要に応じて Skill の静的検証を置きます。

例:

- `SKILL.md` が存在する
- frontmatter が有効
- `name` / `description` が存在する
- `SKILL.md` から参照しているファイルが存在する
- Extension の Tool 名と Skill 内の記述が一致する

Skill の文章そのものを unit test 化しすぎる必要はありません。

---

# ファイル命名ルール

基本的な命名規則は次のとおりです。

| 対象 | ルール |
|---|---|
| TypeScript ファイル | `kebab-case.ts` |
| function | `camelCase` |
| class / type / interface | `PascalCase` |
| constant | `UPPER_SNAKE_CASE` |
| Command | `/foo-bar` |
| Tool 名 | Pi/API 側の命名規則に合わせる |
| Agent definition | `kebab-case.md` |
| Skill directory | `kebab-case` |
| Skill name | lowercase + digits + hyphens |
| Skill 本体 | `SKILL.md` |

例:

```text
research-request.ts
session-start.ts
result-view.ts
run-research.ts
agents/researcher.md
skills/pi-research/SKILL.md
```

---

# ファイル分割の判断基準

ファイルを分ける基準は行数ではなく、**変更理由が異なるかどうか**です。

例えば `research.ts` に次の処理がすべて入っている場合:

```text
schema
validation
agent実行
結果変換
UI表示
```

次のように分割します。

```text
src/tools/research.ts
src/runtime/run-research.ts
src/core/research-request.ts
src/core/research-result.ts
src/ui/research-status.ts
```

一方、小さな処理を過剰に細分化する必要はありません。

例えば:

```text
validate-name.ts
validate-query.ts
validate-options.ts
```

と最初から分けるより、必要性が出るまでは:

```text
validation.ts
```

にまとめます。

Skill 側も同様で、小さい Skill に最初から空の `scripts/`, `references/`, `assets/` を作る必要はありません。

最小構成は:

```text
skills/pi-my-skill/
└── SKILL.md
```

です。

必要になった時点で追加します。

---

# 小規模 package の例

Extension 1つ + Skill 1つであれば、最初は次の程度でも十分です。

```text
pi-my-package/
├── src/
│   ├── index.ts
│   ├── tools/
│   │   ├── index.ts
│   │   └── research.ts
│   ├── runtime/
│   │   └── run-research.ts
│   └── core/
│       ├── research-request.ts
│       └── research-result.ts
│
├── agents/
│   └── researcher.md
│
├── skills/
│   └── pi-research/
│       └── SKILL.md
│
├── tests/
│   ├── core/
│   ├── runtime/
│   └── agents/
│
├── package.json
├── pnpm-lock.yaml
├── tsconfig.json
└── README.md
```

必要のない `agents/`, `commands/`, `events/`, `ui/`, `scripts/`, `references/`, `assets/` は作成しません。

---

# 規模が大きくなった場合

機能が増えた場合も、まずは責務別のトップレベル構成を維持します。

```text
src/
├── commands/
├── tools/
├── events/
├── ui/
├── runtime/
└── core/

agents/
├── scout.md
├── researcher.md
└── reviewer.md

skills/
├── pi-skill-a/
├── pi-skill-b/
└── pi-skill-c/
```

各ディレクトリ内のファイル数が多くなり、明確な機能グループができてからサブディレクトリを導入します。

「将来増えそう」という理由だけで先に深い階層を作らない方針とします。

---

# 最終原則

Extension + Skill + Agent package では、次の境界を維持します。

```text
                    agents/
                       │
               role / capability
                       │
                       ▼
                    skills/
                       │
                 Agent workflow
                       │
                       ▼
commands / tools / events / ui
                       │
                       ▼
                    runtime
                       │
                       ▼
                      core
```

それぞれの役割は次のとおりです。

- **`agents/`**
  - Agent の役割・prompt・tools・capability / boundary を定義する
- **`skills/`**
  - Agent に「いつ、なぜ、どう実行するか」を教える
- **`commands/`, `tools/`, `events/`, `ui/`**
  - Pi との接点を提供する
- **`runtime/`**
  - Pi に依存して実際のユースケースを実行する
- **`core/`**
  - Pi に依存しないロジックを提供する

Agent / Skill は Extension の実装を複製する場所ではありません。

**Agent = 誰が実行するか、Skill = 何をどう実行するか、Extension = 機械的な実行機能**という分担を基本とします。

---

# 関連ドキュメント

- Pi Packages（公式）: https://pi.dev/docs/latest/packages
- Pi Extensions（公式）: https://pi.dev/docs/latest/extensions
- Pi Skills（公式）: https://pi.dev/docs/latest/skills
- pi-subagents Agents: https://github.com/nicobailon/pi-subagents/blob/main/docs/agents.md

Pi の公式仕様では、Pi package は Extension と Skill を同一 package に含めることができ、`package.json` の `pi.extensions` / `pi.skills` で明示できます。Agent の配布方法は利用する Agent runtime / package の仕様に従います。`pi-subagents` を使用する場合は package 内の Agent directory を公開できます。

また、Skill は `SKILL.md` を持つディレクトリを基本単位とし、必要に応じて `scripts/`, `references/`, `assets/` などの補助ファイルを同梱できます。
