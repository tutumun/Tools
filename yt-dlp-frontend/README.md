# yt-dlp ダウンローダー

Chrome / Firefox で開いているページから動画の候補を検出し、Windows に入っている yt-dlp で保存する拡張機能です。

## セットアップ

Windows 10 / 11 を対象にしています。yt-dlp、FFmpeg、Deno の Windows 実行ファイルが必要です。以下をリポジトリのルートで実行すると、両ブラウザー向けの拡張機能を生成し、現在の Windows ユーザーにローカル連携ホストを登録します。管理者権限は不要です。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\yt-dlp-frontend\setup.ps1
```

通常は PATH から各ツールを探します。必要に応じて `-YtDlp`、`-Ffmpeg`、`-Deno` で実行ファイルの絶対パスを指定できます。フォルダーを移動した場合や、実行ファイルのパスが変わった場合は再実行してください。`-BuildOnly` を指定すると生成だけ行い、レジストリには登録しません。

### Chrome

1. `chrome://extensions/` を開き、「デベロッパー モード」をオンにします。
2. 「パッケージ化されていない拡張機能を読み込む」で `yt-dlp-frontend/.build/chrome` を選びます。

### Firefox

1. `about:debugging#/runtime/this-firefox` を開きます。
2. 「一時的なアドオンを読み込む」で `yt-dlp-frontend/.build/firefox/manifest.json` を選びます。

一時的なアドオンは Firefox を再起動するたびに読み込み直します。通常版 Firefox に常設するには Mozilla の署名が必要です。

## 使い方

1. 動画のページを開き、拡張機能のアイコンを押します。
2. アイコン直下のポップアップで、ページ URL や検出した候補を選びます。URL の直接入力もできます。候補が出ない場合は元のページで動画を再生し、ポップアップを開き直して「再検出」を押します。
3. 保存先を変える場合は「保存先の設定」で「フォルダーを選ぶ」を押し、Windows のダイアログで選択します。ポップアップが閉じても選んだフォルダーは保存されます。「既定に戻す」を押すと Windows のダウンロード フォルダーに戻ります。設定はブラウザーごとに保存されます。
4. 「ダウンロード」を押します。ポップアップを閉じてもブラウザーが開いている間は処理が続きます。アイコンを押し直すと進捗や保存したファイルのパスを確認できます。

「ダウンロード状況」のゴミ箱ボタンを押すと、完了・失敗のメッセージを消せます。進行中のダウンロードは引き続き表示されます。

画質は既定で「最高画質（自動）」です。YouTube のプレーヤー情報や HLS・DASH の配信リストから解像度が分かる場合は、動画検出時に画質の一覧を表示します。一覧に出ない場合は「画質を取得」を押すと、yt-dlp で画質だけを確認します。動画の保存は「ダウンロード」を押したときに始まります。解像度を指定したファイルには `[720p]` のような表記が付きます。

ページから取得できる候補は、動画要素、動画のメタデータ、一部サービスの埋め込みプレーヤー、ブラウザーから確認できる MP4・HLS・DASH などの URL です。保存できる形式は yt-dlp と配信元に依存します。URL ごとに動画を 1 件保存します。

拡張機能は yt-dlp の個人設定ファイルを読み込みません。DRM の解除には対応していません。

### X でログインが必要な投稿

1. ブラウザーで X にログインし、動画の投稿を開きます。
2. 拡張機能で投稿 URL を選びます。初回は「X のログイン情報へのアクセスを許可」を押し、ブラウザーの権限リクエストを許可します。権限の確認でポップアップが閉じたら開き直してください。
3. 「X のログイン状態を使う」をオンにしてダウンロードします。

この設定をオンにしたダウンロードでは、X のセッションに必要な Cookie だけを Windows の連携ホストに渡します。連携ホストは現在の Windows ユーザーがアクセスできる一時ファイルを使い、処理終了時に削除します。X 以外の URL にはログイン状態を使いません。

すでに拡張機能を読み込んでいる場合は、`setup.ps1` を再実行してからブラウザーの拡張機能管理画面で再読み込みしてください。

## ローカル連携ホストの登録解除

ブラウザーから拡張機能を削除した後、次のキーを削除するとローカル連携ホストの登録を解除できます。登録解除後は `.build` フォルダーも削除できます。

```powershell
Remove-Item -LiteralPath 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\local.tools.yt_dlp_frontend'
Remove-Item -LiteralPath 'HKCU:\Software\Mozilla\NativeMessagingHosts\local.tools.yt_dlp_frontend'
```

参考資料は [Chrome の Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[MDN の Native Messaging](https://developer.mozilla.org/ja/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)、[yt-dlp の公式ドキュメント](https://github.com/yt-dlp/yt-dlp#readme) です。
