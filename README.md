# Word Cards

自分専用の英単語カードを作る Cloudflare Workers アプリ。単語を入力すると Claude が次の情報を英語で生成し、カードとして保存します。

- **Frequency** — 使用頻度（5段階 + CEFR レベル + どんな場面で使われるか）
- **Image** — 単語のコアイメージ（絵文字・中心となるイメージ・類義語とのニュアンスの違い）
- **Examples** — 例文 3 つ（場面つき）
- **Picture** — 単語の場面を描いたイラスト（カードの表示後に自動で追加、描き直し可能）
- 発音記号・品詞・定義・コロケーション・類義語

カードの見方と復習:

- **検索と追加** — 入力欄は共通。入力すると手持ちのカードを検索し、「Make card」で新しいカードを作る
- **表示切り替え** — 絵が並ぶカード表示と一覧表示。押すと詳細が開く。CEFR レベル（A1〜C2）での絞り込みと、レベルごとのグループ表示
- **Learned** — 覚えた単語にチェック。覚えた・まだ、での絞り込みも可能
- **Test** — 絞り込み中のカードからランダムに最大 10 枚を出題。答えを見て自分で採点する

## 構成

| 部分 | 技術 |
|---|---|
| ホスティング / API | Cloudflare Workers (`src/index.ts`) |
| フロントエンド | 静的 HTML (`public/index.html`)、Workers Static Assets で配信 |
| データ保存 | Cloudflare D1 (SQLite) |
| カード生成 | Claude API (`claude-haiku-5-5`、構造化出力) (`src/generate.ts`) |
| イラスト | Claude が場面を考え、Workers AI (`flux-1-schnell`) が描画 (`src/image.ts`)。D1 に保存 |
| アクセス制限 | `APP_PASSWORD` によるパスワード認証 |

## セットアップ

前提: Node.js、Cloudflare アカウント、[Anthropic API キー](https://console.anthropic.com/)。

```sh
npm install
npx wrangler login

# D1 データベースを作成し、表示された database_id を wrangler.jsonc に貼り付ける
npx wrangler d1 create word-cards
npm run db:migrate:remote

# シークレットを登録
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put APP_PASSWORD

npm run deploy
```

デプロイ後、表示された `https://word-cards.<your-subdomain>.workers.dev` を開き、`APP_PASSWORD` でログインします。

## ローカル開発

```sh
cp .dev.vars.example .dev.vars   # 値を書き換える
npm run db:migrate:local
npm run dev                      # http://localhost:8787
```

## API

すべて `Authorization: Bearer <APP_PASSWORD>` が必要です。

| メソッド | パス | 内容 |
|---|---|---|
| `GET` | `/api/cards` | カード一覧 |
| `POST` | `/api/cards` | `{"word": "..."}` でカード生成。既存ならそのカードを返す（`"replace": true` で再生成） |
| `PATCH` | `/api/cards/:id` | `{"learned": true}` で覚えたかどうかを保存 |
| `DELETE` | `/api/cards/:id` | カード削除（イラストも削除） |
| `POST` | `/api/cards/:id/image` | イラストを生成（既にあれば描き直し） |
| `GET` | `/api/cards/:id/image` | イラスト（JPEG） |

## メモ

- パスワード認証の代わりに（または併用して）[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/applications/) をかけると、Google アカウント等でのログインに限定できます。
- 生成内容を変えたいときは `src/generate.ts` の `CardSchema`（項目）と `SYSTEM`（指示）を編集します。
