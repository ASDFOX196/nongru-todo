# 手机后台推送

本服务使用 Cloudflare Workers、D1 和 Web Push。提醒正文固定为“有一条待办提醒，请打开记事本查看”，不发送或保存待办标题、备注、班组名称。后台保存设备推送订阅、提醒 ID 和触发时间。定时任务每分钟检查一次，因此通知可能比设定时间晚约一分钟，手机推送服务也可能继续延迟。

首次部署需要一台可运行 Node.js 22+ 的电脑和一个 Cloudflare 账号。Cloudflare 免费额度可能调整，使用量超出免费额度时请先检查账号账单设置。

## 1. 创建 Cloudflare 数据库

在电脑终端进入 `worker` 目录并安装工具：

```sh
npm install
npx wrangler login
npm run db:create
```

`db:create` 会输出一个 `database_id`。把它复制到 `wrangler.toml` 的 `database_id` 项，替换 `REPLACE_WITH_D1_DATABASE_ID`。然后创建表：

```sh
npm run db:migrate:remote
```

## 2. 生成并保存密钥

运行：

```sh
npm run generate-keys
```

命令会显示三行密钥。把 `VAPID_PUBLIC_KEY` 填到 `wrangler.toml` 中对应配置，并把 `VAPID_SUBJECT` 改成你自己的联系邮箱，例如 `mailto:you@example.com`。

另外两项是私密值，只通过 Wrangler 保存到 Cloudflare，**不要放进仓库、网页源码或聊天消息**：

```sh
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put PUSH_API_TOKEN
```

每条命令会提示粘贴对应的密钥。保留 `PUSH_API_TOKEN` 的副本，之后要输入记事本应用的推送设置。

## 3. 发布 Worker

```sh
npm run deploy
```

Wrangler 会显示 Worker 地址，格式类似 `https://nongru-todo-push.<你的账号>.workers.dev`。不要公开 `PUSH_API_TOKEN` 或 `VAPID_PRIVATE_KEY`。

## 4. 在记事本启用手机推送

打开记事本网页，点右上角 `⋯`，在“手机后台推送”里填入 Worker 地址和 `PUSH_API_TOKEN`，点“保存推送设置”，再点“启用此设备推送”并允许通知。点“发送测试提醒”确认手机收到通知。每台设备都要各自启用一次。`PUSH_API_TOKEN` 会保存在当前浏览器的本地存储中，不会写入记事本数据或 GitHub 仓库；不要把它发给他人或提交到代码仓库。

iPhone/iPad：先用 Safari 打开记事本，点“分享”→“添加到主屏幕”，从主屏幕打开应用后再启用推送。Android：使用 Chrome 等支持 Web Push 的浏览器，并允许网站和系统通知。

应用会向后台同步未来 30 天内需要触发的提醒时间；每次打开应用及修改待办/规则时会刷新。后台不会接收待办文字。关闭推送时，只会取消当前设备的订阅。
