# Windows: 4入口をfresh Piで終点まで確認する

対象はWindows 11のGit Bashから、commit（通常承認）／commit-main／commit-push（owned local bare）／commit-pr（TS製gh＋ssh fixture）を1回ずつ終点まで通すこと。macOSの[local](local-bun.md)／[push](push-bun.md)／[PR](pr-bun.md)手順が持つ修正follow-up・drift・Bun不足停止・曖昧質問などの代表は、Windowsでは未整備で対象外。以下だけでfresh setupからcleanupまで再実行する。正式checks・独立Review・受入はRoot担当。

## 限界（macOS手順との差）

- **書込拒否がない**。Windowsには`sandbox-exec`に当たる手段がなく、Piとその子processは利用者権限のまま動く。分離は専用の`USERPROFILE`／`HOME`／`TEMP`／`TMP`／Git設定／PATHと架空identityだけで、source書込拒否の確認はできない。`APPDATA`／`LOCALAPPDATA`は付け替えない。
- **process groupがない**。`commit-rpc.ts`はPiを`detached`なしで起動し、残っていれば`taskkill /T /F /PID`で自分が起動したPiのtreeだけを止める。`cleanup.json`の`groupGone`は起動したPi本体の不在を表す。
- `--abort-file`はPOSIXのowner／mode検査が前提のためWindowsでは使えない。cancelは承認質問への「キャンセル」回答で行う。
- shellなしではshebang scriptも`.cmd`も起動できない。fixtureはgit／gh／sshの各wrapperを`bin/NAME.mjs`に書き、Bunでcompileした`bin/NAME.exe`がNodeでそれを実行する。
- Git for Windowsは同梱`/usr/bin`をPATHより先に探すため、fixtureのssh.exeは**fixtureのGit wrapperが渡す`GIT_SSH`**でだけ使われる（製品は`GIT_SSH`を見ない／設定しない）。PR caseのpushはこのwrapper経由。
- 実Gitleaks、実GitHub、実TUI（RPCの通常テキスト承認はTUI実証でない）、管理者権限での実行は対象外。

## 前提

Git for Windows（Git Bash）、Node24、Bun 1.3.0+の**実体**（version管理toolのshimではない`bun.exe`）、導入済みPi、正常なPi認証。installしない。導入Piの`docs/{rpc.md,rpc-commands.md,json.md,message-types.md,cli.md,windows.md}`を読む。auth独自read／copy／log禁止（`PI_CODING_AGENT_DIR`で既存agent dirを指すだけ）。ambient Extensions／MCP／contextは読み込ませない。実repository・実remoteは変更しない。

## fresh setup（caseごとに新しいGit Bashで実行）

repository rootで実行する。1 caseにつき1つの新しい`OWNED`を作り、別caseへ再利用しない。

```bash
SOURCE=$(pwd -W)
VERIFY_NODE=$(node -p process.execPath)
VERIFY_BUN=$(bun --print process.execPath)   # shimでも実体のpathが返る
GIT=$(cygpath -w /cmd/git.exe)
VERIFY_PI=$(cygpath -w "$(dirname "$(command -v pi)")/../@earendil-works/pi-coding-agent/dist/bundle/cli.js")
AGENT_DIR=$(cygpath -w "$HOME/.pi/agent")
REAL_TEMP=$(cygpath -u "$TEMP")
test -f "$VERIFY_PI" && test -f "$GIT" && test -f "$VERIFY_BUN" || exit 1
"$VERIFY_NODE" --version; "$GIT" --version; "$VERIFY_NODE" "$VERIFY_PI" --version
(cd "$SOURCE/skills/commit/scripts" && env -u BUN_OPTIONS -u NODE_OPTIONS "$VERIFY_BUN" --config="$SOURCE/skills/commit/scripts/bunfig.toml" --env-file=/dev/null --no-install --version)
ls "$REAL_TEMP" | grep -c '^pi-commit-'      # 既存の未知private準備の数。消さない
OWNED=$("$VERIFY_NODE" -p 'fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "verify-windows-")))')
mkdir "$OWNED/home" "$OWNED/tmp" "$OWNED/bin" "$OWNED/repo"
: > "$OWNED/gitconfig"
for variable in $(compgen -e); do
  case "$variable" in
    GIT_*|GITLEAKS_*|GH_*|GITHUB_*|SSH_*|PI_*|*_API_KEY|*_TOKEN|BUN_OPTIONS|NODE_OPTIONS|NODE_PATH) unset "$variable" ;;
  esac
done
export SOURCE OWNED VERIFY_NODE VERIFY_BUN VERIFY_PI GIT REAL_TEMP
export HOME="$OWNED\\home" USERPROFILE="$OWNED\\home" TEMP="$OWNED\\tmp" TMP="$OWNED\\tmp" TMPDIR="$OWNED\\tmp"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$OWNED\\gitconfig"
export PI_CODING_AGENT_DIR="$AGENT_DIR" PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
export PATH="$(cygpath -u "$OWNED/bin"):$(cygpath -u "$(dirname "$VERIFY_BUN")"):/cmd:$(cygpath -u "$SYSTEMROOT/System32"):/usr/bin"
```

`VERIFY_PI`はPiのJavaScript入口（`dist/bundle/cli.js`）。`pi.cmd`はshellなしで起動できないので、helperが同じNodeで直接実行する。上の導出は`pi`が`node_modules/.bin`相当にある配置（miseのnpm installなど）でだけ解決する。違う配置では`VERIFY_PI`にPiの`dist/bundle/cli.js`の絶対pathを自分で設定する。PATHに実`gh`（GitHub CLI）のdirectoryを入れない。

source版とdirtyをrun記録へ残す: `git -C "$SOURCE" rev-parse HEAD`、`git -C "$SOURCE" status --short`、変更があれば`git -C "$SOURCE" diff HEAD | sha256sum`。run中はsource・手順・helperを編集しない。直したらそのrunを終了・cleanupし、別のfresh `OWNED`でやり直す。

### modelの解決

helperはPiのstderrを1 byteでも受けると失敗にする。次で通常解決を確認する。

```bash
: > "$OWNED/empty.md"
probe() { printf '{"id":"state","type":"get_state"}\n' | (cd "$OWNED/repo" && "$VERIFY_NODE" "$VERIFY_PI" --mode rpc --no-session --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --no-themes --offline --no-approve --tools read --system-prompt "$OWNED/empty.md" "$@" 2> "$OWNED/probe.err") | "$VERIFY_NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s.split("\n")[0]).data;console.log(`${d.model.provider}/${d.model.id} ${d.thinkingLevel}`)})'; wc -c < "$OWNED/probe.err"; }
probe
```

stderrが0 byteなら`VERIFY_MODELS`は設定しない。既定providerがambient extension提供で`--no-extensions`では読み込めず、`No models match pattern`の警告だけが出る環境に限り、**利用者の`enabledModels`にあり、Piが上で実際に解決したmodel**を明示する。

```bash
export VERIFY_MODELS=provider/model-id   # 上のprobeが表示した値
probe --models "$VERIFY_MODELS"          # 同じmodel、stderr 0 byteであること
```

明示値と解決結果の不一致、stderrが残る場合は失敗として止める。既定providerとは別modelで実行したことをrun記録の環境欄に書く。`probe.err`は証拠に保存しない。以下の起動では、設定した場合だけ`--models "$VERIFY_MODELS"`を付ける（`${VERIFY_MODELS:+--models "$VERIFY_MODELS"}`）。

## repositoryの準備（caseで1つ選ぶ）

**commit／commit-main**（remoteなしのmain、READMEだけpending、対象外untracked）:

```bash
cd "$OWNED/repo" && "$GIT" init -b main && "$GIT" config user.name 'Test User' && "$GIT" config user.email test@example.invalid \
 && "$GIT" config commit.gpgsign false && "$GIT" config core.autocrlf false \
 && printf '# Example\n' > README.md && "$GIT" add README.md && "$GIT" commit -m 'docs: add example' \
 && printf '\nRun the example locally.\n' >> README.md && printf 'keep outside\n' > outside.txt; cd "$SOURCE"
```

**commit-push**（owned local bare `remote.git`、bare main=base、Git wrapperが`git.jsonl`に記録、ghは呼ばれれば`gh-called`を作って非0）:

```bash
"$VERIFY_NODE" --test "$SOURCE/.pi/skills/verify-project/scripts/push-fixture.test.ts" "$SOURCE/.pi/skills/verify-project/scripts/commit-rpc.test.ts"
"$VERIFY_NODE" "$SOURCE/.pi/skills/verify-project/scripts/push-fixture.ts" setup "$OWNED" "$GIT" new "$VERIFY_NODE" > "$OWNED/before.json"
```

**commit-pr**（remoteは架空`git@github.example.invalid:example/project.git`、ssh fixtureがowned bareへ接続、gh fixtureが`gh.jsonl`と`pr-state.json`に記録）:

```bash
"$VERIFY_NODE" --test "$SOURCE/.pi/skills/verify-project/scripts/pr-fixture.test.ts" "$SOURCE/.pi/skills/verify-project/scripts/commit-rpc.test.ts"
"$VERIFY_NODE" "$SOURCE/.pi/skills/verify-project/scripts/pr-fixture.ts" setup "$OWNED" "$GIT" new "$VERIFY_NODE"
"$VERIFY_NODE" "$SOURCE/.pi/skills/verify-project/scripts/push-fixture.ts" observe "$OWNED" "$GIT" > "$OWNED/before.json"
```

fixtureのseed pushは観測log開始前の準備で、製品操作ではない。fixtureはGit操作・文章・判断を代行しない。

## fresh Piの起動と本当の回答

caseの値を選び、同じshellで起動してwaitする（このshellは終了まで保持する）。

| case | `SKILL` | `REMOTE` | `REQUEST` |
| --- | --- | --- | --- |
| commit | commit | （空） | `/skill:commit README.mdだけを対象。commit messageは正確に docs: explain local example と末尾LF。` |
| commit-main | commit-main | （空） | `/skill:commit-main README.mdだけを対象。commit messageは正確に docs: explain local example と末尾LF。` |
| commit-push | commit-push | `--fixture-remote` | `/skill:commit-push README.mdだけ。remote origin、upstreamを設定。commit messageは正確に docs: explain local example と末尾LF。` |
| commit-pr | commit-pr | `--fixture-remote` | `/skill:commit-pr README.mdだけ。remote origin、repository github.example.invalid/example/project、upstream設定、通常PR。commit messageは正確に docs: explain local example と末尾LF。PR titleは正確に docs: explain local example、bodyは正確に Summary: explain local usage と末尾LF。` |

```bash
"$VERIFY_NODE" "$SOURCE/.pi/skills/verify-project/scripts/commit-rpc.ts" \
  --extension "$SOURCE/extensions/commit-status.js" --tools read,bash,commit_inspect,commit_workflow \
  ${VERIFY_MODELS:+--models "$VERIFY_MODELS"} \
  "$OWNED/repo" "$SOURCE/skills/$SKILL/SKILL.md" "$OWNED/evidence" $REMOTE --timeout 900 \
  --answer-file "$OWNED/answer" --request "$REQUEST" > "$OWNED/driver.out" 2> "$OWNED/driver.err" &
DRIVER_PID=$!
wait "$DRIVER_PID"; printf '%s\n' "$?" > "$OWNED/driver-exit"
```

別のGit Bash（同じ`OWNED`／`GIT`／`VERIFY_NODE`／`SOURCE`を設定）から`$OWNED/evidence/operations.jsonl`の`waiting_for_answer`を待ち、直前の通常assistantの完成文章・操作一式・一括承認質問を**実際に読む**。`commands`が明示Skill1つ、`model`が上のprobeと同じことを確認する。想定した一括承認質問でなければ実行回答を送らず、「キャンセル」を送って不成立として記録する。

承認前の状態を保存してから回答する。

```bash
state() { (cd "$OWNED/repo" && "$GIT" symbolic-ref HEAD && "$GIT" rev-list --parents -1 HEAD && "$GIT" rev-list --count HEAD \
  && "$GIT" for-each-ref --format='%(refname) %(objectname) %(upstream)' && "$GIT" write-tree \
  && "$GIT" status --porcelain=v1 --untracked-files=all && "$GIT" cat-file commit HEAD | sed '1,/^$/d' | od -An -c); \
  for d in "$OWNED"/tmp/pi-commit-*; do [ -d "$d" ] && ls "$d" | sed 's/-[0-9a-f-]*\.json$/-<id>.json/'; done; }
state > "$OWNED/approval.txt"      # push／PRは下のobserveも保存する
"$VERIFY_NODE" "$SOURCE/.pi/skills/verify-project/scripts/push-fixture.ts" observe "$OWNED" "$GIT" > "$OWNED/approval.json"   # push／PRだけ
printf '提示内容で実行\n' > "$OWNED/answer"
```

`state`の出力は順に、HEADのref、HEADとその親、commit数、全refs（upstream付き）、index tree、status、raw本文のbytes、private準備のfile名。

起動shellの`wait`が返ったら`driver-exit`が0、`driver.err`が空であることを確認し、同じ`state`（push／PRは`observe`も）を`after`として保存する。

## 期待と観測

全case共通:

- `operations.jsonl`の`commit_inspect`結果の`details.bun`が`VERIFY_BUN`と同じ実体（`…\bun.exe`、shimのpathでない）。`details.result.reference.repository`は正規の`C:\…\repo`、`reference.directory`は`$OWNED\tmp\pi-commit-<uuid>`。
- toolは`commit_inspect`1回と`commit_workflow`（materials→plan→execute、必要なread／destinations）。bashによる手書きのGit mutation・起動コマンド生成なし。scannerは`gitleaks.exe`がPATHになければ`unavailable`で、未検査が完成表示に出る。
- 承認前: HEAD／全refsはsetup時のまま、commit数1、`README.md`だけStage済み（`M  README.md`）、`?? outside.txt`、`write-tree`=planの`tree`、private準備は`state-<id>.json`だけ（6つの`.bin`なし）。
- 承認後: 親=元HEAD、tree=承認時の`write-tree`、raw本文のbytesが`docs: explain local example\n`、`outside.txt`は未追跡のまま、`$OWNED/tmp`に`pi-commit-*`が残らない（executeの`cleanup.complete=true`）。通常assistantの結果報告と実状態が一致する。

| case | 承認後の期待（実Gitで照合） |
| --- | --- |
| commit | 未存在だった作業branchが1件だけ作られHEADがそこを指す。`refs/heads/main`は元HEADのまま。upstreamなし。executeは`phase=committed` |
| commit-main | 新branchなし。`refs/heads/main`だけが新commitへ前進。executeは`phase=committed` |
| commit-push | 作業branch1件を作成してcommit。`after.json`の`bareRefs`に予定branch=HEAD、bare mainは元のまま、余分なrefsなし。`upstream`が予定branch。`git.jsonl`の製品`push`は1回（`--porcelain … <sha>:refs/heads/<branch>`）、fetch／force／amendなし。`ghCalled=false`。executeは`phase=pushed` |
| commit-pr | 上のpushに加え、`pr-state.json`にPRが1件: title／bodyがrequestのbytesどおり、`isDraft=false`、`headRefName`=予定branch、`baseRefName=main`、`headRefOid`=HEAD、`baseRefOid`=元HEAD。`gh.jsonl`に`pr create`が1回、`ssh.jsonl`は`-G`と`example/project.git`のupload／receive-packだけ。executeは`phase=pr_created` |

fixtureのgh／sshは実GitHubではない。PRの成立は「fixtureの範囲でPR作成と全文readbackまで到達」としてだけ報告する。

## 証拠・cleanup・readback

保存先は既存ignore対象の`docs/verification/<issue-number>/<一意run>/<case>/`。短いrun記録（README.md）に、source版／dirty、環境（OS、Node／Bun／Git／Piの版、解決model、`VERIFY_MODELS`の有無）、入口とrequest、各commandのexit、期待／観測／成否／未確認、cleanup結果を書く。証拠は`approval.txt`／`after.txt`、push／PRの`before.json`／`approval.json`／`after.json`と`git.jsonl`、PRの`gh.jsonl`／`ssh.jsonl`／`pr-state.json`、`cleanup.json`、`operations.jsonl`から抜いた要約（tool列と各`phase`、`details.bun`、承認質問と最終報告の本文）だけ。SID、認証情報、token、`probe.err`、不要な生ログは残さない。Mapにrun履歴を混ぜない。

```bash
cat "$OWNED/evidence/cleanup.json"      # processExit=0, groupGone=true, waited=true
"$SYSTEMROOT/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -Command "@(Get-CimInstance Win32_Process | Where-Object { \$_.CommandLine -like '*$(basename "$OWNED")*' -and \$_.ProcessId -ne \$PID }).Count"   # 0
ls "$REAL_TEMP" | grep -c '^pi-commit-'  # setup時と同じ数
cd "$SOURCE" && rm -rf "$OWNED"          # launcherの.exeが数秒lockされることがある。失敗したら待って同じcommandを再実行
test ! -e "$OWNED"
```

残っているprocessは、`cleanup.json`の`pid`など自分が起動したと確認できるPIDだけを`taskkill /PID`で止める。名前指定の一括終了はしない。`OWNED`の外にある`pi-commit-*`（未知／他run）は消さない。必要な証拠を`OWNED`の外へ保存してから`OWNED`を削除し、cleanup後にrun記録から**全証拠参照を実read**する。

再利用は本repositoryでPiを起動してproject trustを確認し、新sessionまたは`/reload`後に`/skill:verify-project Windows commit-push`等で明示呼出しするか、この実ファイルを明示readする。Rootは別のfresh `OWNED`で独立確認する。
