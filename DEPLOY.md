# 手机上直接玩：免费部署到云端（不用 GitHub、不用开电脑）

部署完成后你会得到一个固定网址（形如 `https://love-letter-xxxx.onrender.com`）。
**所有手机打开这个网址就能创建/加入房间**，不需要电脑开服务器，也不需要同一个 WiFi。

> 为什么不用 GitHub / GitLab？
> - GitHub 需要额外账号；
> - GitLab.com 会拦截中国大陆的新注册（会跳转到极狐）。
> 所以这里用 **Codeberg**（邮箱注册、无需手机号、无需 GitHub）放代码，Render 用「公开仓库地址」直接拉取，连 Git 账号都不用绑定。

---

## 一、需要注册的账号（都免费）

| 账号 | 用途 | 注册方式 |
|---|---|---|
| **Codeberg**（codeberg.org） | 放代码（公开仓库） | 邮箱 + 用户名 + 密码，不需要手机号/GitHub |
| **Render**（render.com） | 跑游戏的免费服务器 | 邮箱 + 密码注册（或用 Google 登录） |

> Render 免费方案**不需要信用卡**；免费实例闲置 15 分钟会休眠（下面有说明）。

---

## 二、第一步：把代码放到 Codeberg（公开仓库）

1. 打开 <https://codeberg.org/user/sign_up> ，用邮箱注册并登录（收邮件点验证链接）。
2. 右上角 **+ → 新建仓库（New Repository）**：
   - 仓库名：`love-letter`
   - **可见性：必须选「公开 / Public」**（Render 用「公开仓库地址」拉代码，私有仓库它读不到）
   - 不要勾选"初始化仓库"（不要 README/gitignore）
   - 点创建
3. 生成推送令牌：右上角头像 → **设置 → 应用（Applications）** → **生成令牌（Generate New Token）**
   - 名称随便写，如 `deploy`
   - 权限勾选 **`repository: read and write`**
   - 生成后复制那串 token（只显示一次）
4. 在电脑上打开 PowerShell，进入项目目录，执行（把用户名、token 换成你自己的）：

```powershell
cd "D:\dsh workplace\表格\love-letter"
git branch -M main
git remote add origin https://你的Codeberg用户名:你的Token@codeberg.org/你的Codeberg用户名/love-letter.git
git push -u origin main
```

> 推送成功后，仓库地址就是：`https://codeberg.org/你的用户名/love-letter`
> 可以先在浏览器打开确认能看到 `server.js`、`public/` 等文件。

---

## 三、第二步：在 Render 部署（用「公开仓库地址」）

1. 打开 <https://dashboard.render.com/register> ，用**邮箱 + 密码**注册并登录（不用 GitHub）。
2. 点 **New → Web Service**。
3. 选择 **Public Git Repository**（公开 Git 仓库）标签页，填：

```
https://codeberg.org/你的Codeberg用户名/love-letter
```

点 **Connect**。
4. 按下表填写：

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

5. 点 **Deploy**，等 1–3 分钟。日志出现 `🎴 情书 Love Letter —— 服务器已启动` 就成功了。
6. 页面顶部显示网址：`https://love-letter-xxxx.onrender.com` —— 这就是发给朋友的固定地址。

> 用「公开仓库」方式部署时 Render 不支持自动部署：以后改了代码，在 Render 页面点 **Manual Deploy → Deploy latest commit** 即可。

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
- **代码是公开的**：Codeberg 仓库必须公开，Render 才能拉取；项目里没有密钥，公开无妨。

### 可选：让它一直不休眠（懂一点再弄）

用免费的定时任务服务（如 cron-job.org，邮箱注册）每 10 分钟访问一次 `https://你的网址/api/health`。
注意：这样会消耗满 750 小时/月（≈31 天），月底可能被暂停，自己权衡。

---

## 六、以后改了代码怎么更新

```powershell
cd "D:\dsh workplace\表格\love-letter"
git add -A
git commit -m "更新说明"
git push
```

然后到 Render 服务的 **Manual Deploy → Deploy latest commit** 重新部署（约 1–2 分钟）。

---

## 七、备选方案（万一 Render 用不了）

1. **Bitbucket + Render**：Bitbucket 用邮箱注册，Render 里可以「连接 Bitbucket」用私有仓库 + 自动部署（和上面的区别只是代码托管方）。
2. **Railway**：`npm i -g @railway/cli` → `railway login` → 在项目目录 `railway up`（不用 Git 仓库；试用额度用完后约 $5/月）。
3. **国内轻量云服务器**（阿里云/腾讯云，约 ¥24–40/月）：装 Node 18+，把项目放上去 `node server.js`，用 Nginx 配 HTTPS 域名。只改访问地址，代码不用动。
4. **本机 + 局域网/隧道**（原方案）：双击 `启动游戏.bat`（同一 WiFi）或 `远程联机.bat`（公网隧道，免费但会断）。

---

## 八、排障

| 现象 | 处理 |
|---|---|
| 打开一直显示 "Render 正在启动" | 免费实例冷启动，等 30–60 秒 |
| Render 报 "Failed to clone repository" | 确认 Codeberg 仓库是 **公开** 的，地址末尾不要多 `/`；把地址发给朋友测一下能否浏览器打开 |
| 大厅提示「房间已失效」 | 服务器重启/休眠过，重新创建房间 |
| 分享链接打不开 | 确认 Render 服务是 Live 状态；把完整 `https://` 地址发出去 |
| 朋友网络打不开 onrender.com | 换 Railway/国内服务器，或让朋友用 4G/5G 试一下（部分校园网会拦） |
| 想要看服务器状态 | 打开 `https://你的网址/api/health` 和 `https://你的网址/check` |
| 需要排障连接状态 | 在 Render 环境变量里设 `DEBUG_TOKEN=随便一串密码`，然后访问 `https://你的网址/api/debug/rooms?token=那串密码` 看房间/连接快照 |

---

## 十、Railway 实际部署记录（已完成 ✅）

当前线上地址：**https://love-letter-production-4837f7c8.up.railway.app**

- 代码仓库：<https://github.com/orange383/love-letter>（公开）
- 部署方式：Railway → New Project → Deploy from GitHub repo → orange383/love-letter
- 配置：仓库里的 ailway.json 已指定 Node 构建、
pm start、健康检查 /api/health
- 域名：Settings → Networking → Public Networking → Generate Domain
- 已验证：/api/health 200、静态资源全 200、冒烟测试 19/19、手机视口完整对局（创建/加入/观战/开局/出牌）

### 以后更新代码

1. 改完代码 git push 到 GitHub main 分支（或网页直接编辑）
2. Railway 服务页 → **Deployments** → 右上角 **Deploy** → 选 **Deploy latest commit**
3. 等 1–2 分钟重新部署完成（房间会重置）
