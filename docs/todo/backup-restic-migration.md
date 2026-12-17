# バックアップを restic へ移す計画（2026-12-17 時点・未着手）

計画だけを書く。`backup.sh` / `offsite.sh` / systemd の変更はまだしていない。
未決事項（末尾）が決まってから実装する。決まったもの: パスワードの控え（2026-12-17、3 章）。

## 1. 現状（リポジトリの記述から）

`tango-backup.timer`（毎日 02:00 JST、`Persistent=true`）が `tango-backup.service` を起動する。

1. `backup.sh` … `pg_dump -Fc` を `/var/backups/tango/tango-YYYY-MM-DD.dump` に保存。JST の日付ごとに 1 本。
2. `offsite.sh` … 当日の dump を age の**公開鍵**で暗号化し、rclone で
   `tango-drive:tango-backups` の `daily/` へ送る。月曜は `weekly/`、1 日は `monthly/` にも同じものを複製。
   保持は daily 7 / weekly 4 / monthly 6（`rclone delete --min-age` で 7d / 28d / 186d）。手元の dump は 7 日。
   最終成功時刻を `/var/lib/tango/last-offsite` に書く。
3. `notify-backup.sh` … `ExecStartPost`。全部成功した日だけ Uptime Kuma の push URL を叩く。

- デプロイ前の `backup.sh --predeploy` は時刻付きの名前で手元に 5 本だけ残す。**Drive へは送っていない。**
- Drive の権限は `drive.file` スコープ。秘密鍵は LXC の外に保管。2026-09-25 に Drive からの復元を実機で確認済み
  （`docs/todo/production-hardening.md` の記録）。
- systemd のユニットファイル自体はリポジトリに入っていない（LXC 上にだけある）。
- **本番がいまこの通りに動いているかは未確認。** 本番は自宅サーバーの LXC で、この計画を書いた側からは見えない。
  移行前に `systemctl list-timers tango-backup.timer` と `/var/lib/tango/last-offsite` で確かめる。

## 2. なぜ移すか

本人の動機: **世代のフォルダ分け（daily / weekly / monthly への複製と個別の削除）をやめ、肥大化を抑えたい。**

- 世代管理が `restic forget` の 1 行になり、`offsite.sh` の複製と削除の分岐が消える。
- 重複排除が効くので、保持する世代が増えても容量はほぼ差分ぶんしか増えない。
- 正直な補足: 2026-09-19 時点の dump は **63KB**。今の方式でも 17 世代で約 1MB なので、
  今すぐ容量に困っているわけではない。効くのは「仕組みが単純になること」と「データが増えたときの伸び方」。

## 3. 方式

### 取得

`pg_dump` の圧縮を切って restic に直接流す。`-Fc` の既定（圧縮あり）だと、1 行変わっただけで
ファイル全体のバイト列が変わり、重複排除がほとんど効かない。圧縮は restic 側（リポジトリ形式 v2 の zstd）に任せる。

```sh
restic backup --tag daily \
  --stdin-filename tango.dump \
  --stdin-from-command -- \
  docker compose --project-directory "$script_dir" --env-file "$script_dir/.env" \
    -f "$script_dir/compose.yml" \
    exec -T tango-postgres pg_dump -U tango -d tango -Fc -Z0
```

- `--stdin-from-command` は、コマンドが 0 以外で終わるとスナップショットを作らずに失敗する。
  パイプ（`pg_dump | restic backup --stdin`）より、dump の失敗を取りこぼさない。
  restic 0.17 以降の機能。導入時に LXC の `restic version` で確かめる。
- `--predeploy` は同じ形で `--tag predeploy` を付ける。Drive にも残るようになる（今は手元だけ）。
- 手元の dump（`/var/backups/tango`）は、並行運用のあいだは今のまま残す。移行後に残すかは未決事項。

### 保持

```sh
restic forget --tag daily --keep-daily 7 --keep-weekly 4 --keep-monthly 6
restic forget --tag predeploy --keep-last 5
restic prune
```

- 今の「月曜の分を 28 日」「1 日の分を 186 日」とは数え方が少し違う。restic は
  「直近 4 週それぞれの最後のスナップショット」「直近 6 か月それぞれの最後のスナップショット」を残す。
  戻せる範囲（約 1 週・1 か月・半年）は同じ。
- `prune` は毎日でなく週 1 回で足りる。容量の回収が少し遅れるだけ。
- 月 1 回 `restic check --read-data-subset=10%` で、送り先の中身が読めることを確かめる。

### 復元

```sh
restic dump latest tango.dump > ./x.dump      # タグや日付で選ぶなら snapshots で ID を見てから
./restore.sh ./x.dump                          # 既定は別データベースへ。今の手順のまま
```

`-Z0` の dump も `pg_restore` はそのまま読めるので、`restore.sh` は変えなくてよい。

### 送り先

当面は**今の rclone リモートをそのまま使う**。

```sh
export RESTIC_REPOSITORY=rclone:tango-drive:tango-restic
export RESTIC_PASSWORD_FILE=/etc/tango/backup/restic-password   # 600
```

- フォルダは今の `tango-backups` と分ける。並行運用中に混ざらないようにするため。
- `drive.file` スコープのままで動く（restic が rclone 経由で自分で作ったファイルしか触らない）。
- 代替案: 自宅に rest-server を立てて `--append-only` で受け、`prune` は別のマシンから回す。
  LXC から過去の世代を消せなくなるのが利点。置き場所が自宅だけになるので、Drive を別に残すかとの兼ね合いになる。
  **どちらにするかは未決。**

### パスワードの控え（2026-12-17 決定）

本人の決定: **パスワードの控えも Google Drive に置き、LXC が丸ごと消えても Drive だけで戻せる形にする。**

- 置き場所はリポジトリ（`tango-restic`）とは**別のフォルダ**にする（例: `tango-restic-key/restic-password`）。
- 控えは Drive の Web 画面から手で上げる。`drive.file` スコープの rclone は、Web 画面から上げたファイルを見られない
  （rclone のドキュメントの記述）。なので LXC のトークンでは控えを消せない。
  LXC にはもともとパスワードがあるので、読まれる・読まれないの差はない。
- **承知のうえで受け入れること:** Google アカウント（二要素認証あり）が唯一の鍵になる。
  アカウントが破られると、リポジトリとパスワードが両方そろい、**全世代が読める**。
  逆に Google アカウントに入れなくなると、バックアップも控えも失う。
  二要素認証のバックアップコードは Google の外に置いておく。

### Drive だけで戻す手順（LXC が丸ごと無いとき）

新しい LXC（または手元の PC）で、Google アカウントだけを使って戻す。

1. restic と rclone を入れる。
2. `rclone config` で読み取り専用のリモートを作る。名前は `tango-restore`、スコープは `drive.readonly`
   （全ファイルを読めるが、書き込みも削除もできない）。`drive.file` だと Web から上げた控えが見えない。
   ブラウザの無いマシンでは「Use web browser to automatically authenticate」に `n` と答え、
   表示された `rclone authorize ...` の 1 行をブラウザのある PC で実行し、出たトークンを `config_token>` に貼る。
3. パスワードを取ってくる。

   ```sh
   install -d -m 700 /root/restore
   rclone copy tango-restore:tango-restic-key/restic-password /root/restore/
   chmod 600 /root/restore/restic-password
   ```

4. リポジトリを開いて戻す。

   ```sh
   export RESTIC_REPOSITORY=rclone:tango-restore:tango-restic
   export RESTIC_PASSWORD_FILE=/root/restore/restic-password
   restic snapshots
   restic dump latest tango.dump > ./x.dump
   ./restore.sh ./x.dump
   ```

5. 新しい LXC でバックアップを続けるときは、書き込み用のリモート（`drive.file`）を作り直し、
   そのリモートで `restic snapshots` が開けることを確かめてから timer を有効にする。

## 4. 失うもの（トレードオフ）

| | 今（age） | restic |
| --- | --- | --- |
| LXC が乗っ取られたとき、過去の世代を**読まれる** | 読めない（LXC には公開鍵だけ） | 読める（パスワードが LXC にある） |
| 過去の世代を**消される** | 消せる（Drive のトークンが LXC にある） | 消せる（同じ） |
| 鍵を失ったとき | 秘密鍵が無いと全滅 | パスワードが無いと全滅（控えは Drive にある） |
| Google アカウントが破られたとき | 秘密鍵が別の場所なら読めない | 控えが Drive にあるので全世代が読める（承知のうえ） |

- 読まれる点: 本番 DB がもともと同じ LXC にあるので、乗っ取られた時点で今のデータは読まれる。
  増えるのは「すでに消したデータを過去の世代から読まれる」ぶんで、差は小さいと見る。
- 消される点: 今も同じ。**Drive のゴミ箱（30 日）を無効にしないこと**が実質の保険になる。
  rclone の Drive は既定でゴミ箱へ移すので、`--drive-use-trash=false` を付けない。
  ここを本気で塞ぐなら、送り先を rest-server の `--append-only` にする代替案になる。
- 経緯: `docs/superpowers/plans/2026-08-01-tango-04-production-operations.md` は restic を
  「リポジトリの仕組みが 1 つ増える」として見送り、age だけを足した。今回見直す理由は、
  運用してみて daily / weekly / monthly の複製と個別削除のほうが手間で、
  restic 1 つでそれを置き換えられるため。仕組みは増えるが、`offsite.sh` の分岐と age の鍵管理が減る。
  見送ったときの「秘密鍵を LXC に置かない」という性質は失う（上の表）。

## 5. 移行の手順（骨子）

1. 本番の現状を確かめる（timer が動いているか、`last-offsite` の日時、Drive の `tango-backups` の中身）。
2. LXC に restic を入れ、パスワードを作る。控えを Drive の別フォルダ（`tango-restic-key/`）に Web 画面から上げる。
3. `restic init`（`rclone:tango-drive:tango-restic`）。
4. `backup.sh` に restic へ送る処理を足す。`offsite.sh`（age）は止めずに並行で回す。
5. 初回のスナップショットで、**別データベースへの復元**を通す（`restic dump` → `restore.sh`）。
   行数を本番と突き合わせ、`production-hardening.md` の記録に所要時間と結果を書く。
   **あわせて「Drive だけで戻す手順」（3 章）を実際に一度通す。** LXC の外のマシンで、
   Google アカウントへのログインから `restic dump` → 別 DB への復元までを、LXC の中のものを何も使わずにやる。
6. 並行運用（期間は未決事項）。毎日 restic 側にスナップショットが増えていること、Kuma の ping が続いていることを見る。
7. 切り替え: `offsite.sh` を systemd から外す。Kuma の push は `notify-backup.sh` のまま
   （`ExecStartPost` なので、restic が失敗した日は ping が止まる）。`last-offsite` を restic 成功時に書くよう移す。
8. README の「3. 1日1回バックアップする」「4. 復元を試す」を restic の手順に書き換える。
9. Drive の `tango-backups`（age の分）は、restic 側の monthly が 1 つ以上たまるまで残し、その後に消す。
   消す前に、age の秘密鍵で最後の 1 本を戻せることを確かめておく。

### 切り替えの条件

- restic のスナップショットから別 DB への復元が成功し、行数が一致した。
- 並行運用の期間、restic 側が毎日増え、失敗した日は Kuma が検知できた。
- LXC の外のマシンで、Drive から取った控えのパスワードだけを使って `restic snapshots` を開き、別 DB への復元まで通した。

## 6. 未決事項

- **送り先**: Drive に直接（rclone）か、自宅の rest-server（`--append-only`）か、両方か。
- **並行運用の日数**: 2 週間を目安にするか。
- 移行後も手元の dump（`/var/backups/tango`）を残すか。残すなら restic のローカルリポジトリにするか、今の dump のままか。

決まったこと:

- ~~パスワードの保管場所~~ → Google Drive の別フォルダに置く（2026-12-17、本人）。3 章を参照。

## 参考

- restic の `--stdin-from-command`: https://restic.readthedocs.io/en/stable/040_backup.html （2026-12 時点の stable は 0.20.0）
- rclone 経由のリポジトリ: https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html
- rclone の Drive のスコープ（`drive.file` は Web から上げたファイルを見られない）: https://rclone.org/drive/
- ブラウザの無いマシンでの rclone の認証: https://rclone.org/remote_setup/
