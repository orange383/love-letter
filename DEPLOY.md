# 手机上直接玩：免费部署到云端（不用 GitHub、不用开电脑）

部署完成后你会得到一个固定网址（形如 `https://love-letter-xxxx.onrender.com`）。
**所有手机打开这个网址就能创建/加入房间**，不需要电脑开服务器，也不需要同一个 WiFi。

---

## 一、需要注册的账号（都免费，都不需要 GitHub）

| 账号 | 用途 | 注册方式 |
|---|---|---|
| **GitLab**（gitlab.com） | 存放代码（Render 从它拉代码） | 邮箱注册，不用 GitHub |
| **Render**（render.com） | 跑游戏的服务器 | 直接用 **GitLab 账号登录**（Sign in with GitLab） |

> 网站在国内一般可以直接打开；注册时用常用邮箱即可。Render 免费方案**不需要信用卡**。

---

## 二、第一步：把代码放到 GitLab

1. 打开 https://gitlab.com ，用邮箱注册并登录。
2. 右上角 **New project → Create blank project**：
   - Project name：`love-letter`
   - Visibility：**Private**（私有）即可
   - 不要勾选 "Initialize repository with a README"
   - 点 **Create project**
3. 创建 **Personal Access Token**（给推送代码用）：
   - 右上角头像 → **Edit profile → Access Tokens**
   - Token name 填 `love-letter-deploy`
   - Expiration date 选 3 个月后
   - Scopes 勾选 **`write_repository`**
   - 点 **Create personal access token**，把 `glpat-xxxxxxxx` 复制下来（只显示一次）
4. 在电脑上打开 PowerShell，进入项目目录，执行（把用户名和 token 换成你自己的）：

```powershell
cd "D:\dsh workplace\表格\love-letter"
git branch -M main
git remote add origin https://oauth2:你的Token@gitlab.com/你的GitLab用户名/love-letter.git
git push -u origin main
```

> 第一次推送会弹窗要账号密码？GitLab 现在只认 Token，上面的 URL 已经把 Token 带上了。
> 如果提示 `main` 分支不存在，先执行 `git branch -M main` 再 push。

---

## 三、第二步：在 Render 部署

**方式 A（推荐，直接用界面）**

1. 打开 https://dashboard.render.com/register ，点 **Sign in with GitLab**（用上一步的 GitLab 账号登录，不用另外注册）。
2. 登录后点 **New → Web Service**。
3. 如果提示连接 Git 账号：**Account Settings → Git Deployment Credentials → Add credential → GitLab**，授权后回到创建页面。
4. 选择仓库 `love-letter` → **Connect**。
5. 按下表填写：

| 字段 | 填什么 |
|---|---|
| Name | `love-letter`（决定网址，可自定义） |
| Language | **Node** |
| Branch | `main` |
| Build Command | 留空（或填 `true`） |
| Start Command | `npm start` |
| Compute | **Free** |
| Region | **Singapore**（国内延迟更低） |
| Health Check Path | `/api/health` |

6. 点 **Deploy**，等 1–3 分钟。日志出现 `🎴 情书 Love Letter —— 服务器已启动` 就成功了。
7. 页面顶部会显示网址：`https://love-letter-xxxx.onrender.com` —— 这就是发给朋友的固定地址。

**方式 B（Blueprint 一键）**

仓库里已经有 `render.yaml`，登录 Render 后 **New → Blueprint**，选 `love-letter` 仓库，按提示确认即可（免费 + 新加坡 + `/api/health` 已经配好）。

---

## 四、第三步：手机验收

1. 手机浏览器打开 `https://love-letter-xxxx.onrender.com`。
2. 输入昵称 → **创建房间** → 得到 4 位房间号。
3. 点 **📤 分享邀请**（会调起微信/QQ 分享），或点 **🔳 二维码** 让朋友扫。
4. 朋友打开链接 → 输入昵称 → **加入游戏**；游戏开始后加入的自动进观战席。
5. 手机浏览器菜单里选 **「添加到主屏幕」**，以后像 App 一样点开。

> 第一次打开如果显示「服务器正在唤醒…」，等 30–60 秒即可：免费实例闲置 15 分钟会休眠，游戏进行中有人访问就不会休眠。

---

## 五、免费方案的限制（提前知道，避免误会）

- **闲置 15 分钟休眠**：没有人在线时会休眠，下次第一个人打开要等约 1 分钟（页面有「正在唤醒」提示，会自动重试）。
- **房间存在内存里**：服务器休眠/重启后房间会消失，重新创建房间即可（页面会提示「房间已失效」）。
- **每月 750 实例小时**：一个服务常驻一个月约 744 小时，刚好够；如果一直用外部定时器保活，月底可能被暂停到下月。
- **可能随时重启**：Render 免费实例会有维护/重启，重启后房间同样会重建。
- **延迟**：新加坡节点，国内手机通常 60–150ms，卡牌游戏完全够用。

### 可选：让它一直不休眠（懂一点再弄）

用免费的定时任务服务（如 cron-job.org）每 10 分钟访问一次 `https://你的网址/api/health`。
注意：这样会消耗满 750 小时/月（≈31 天），月底可能被暂停，自己权衡。

---

## 六、以后改了代码怎么更新

```powershell
cd "D:\dsh workplace\表格\love-letter"
git add -A
git commit -m "更新说明"
git push
```

Render 会自动重新部署（约 1–2 分钟）。房间会重建，属于正常现象。

---

## 七、备选方案（万一 Render 用不了）

1. **Railway**：`npm i -g @railway/cli` → `railway login` → 在项目目录 `railway up`（不用 Git 仓库；试用额度用完后约 $5/月）。
2. **国内轻量云服务器**（阿里云/腾讯云，约 ¥24–40/月）：装 Node 18+，把项目放上去 `node server.js`，用 Nginx 配 HTTPS 域名。只改访问地址，代码不用动。
3. **本机 + 局域网/隧道**（原方案）：双击 `启动游戏.bat`（同一 WiFi）或 `远程联机.bat`（公网隧道，免费但会断）。

---

## 八、排障

| 现象 | 处理 |
|---|---|
| 打开一直显示 "Render 正在启动" | 免费实例冷启动，等 30–60 秒 |
| 大厅提示「房间已失效」 | 服务器重启/休眠过，重新创建房间 |
| 分享链接打不开 | 确认 Render 服务是 Live 状态；把完整 `https://` 地址发出去 |
| 朋友网络打不开 onrender.com | 换 Railway/国内服务器，或让朋友用 4G/5G 试一下（部分校园网会拦） |
| 想要看服务器状态 | 打开 `https://你的网址/api/health` 和 `https://你的网址/check` |
| 需要排障连接状态 | 本机访问 `https://你的网址/api/debug/rooms`（只限本机；线上可设 `DEBUG_TOKEN` 环境变量后带 `?token=` 访问） |
