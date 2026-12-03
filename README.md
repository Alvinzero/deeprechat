# DeepRechat 深续

DeepRechat 是基于 DeepSeek 官方网页版交互和公开 Chat Demo 进行二次开发的中文 AI 聊天工作台。在保留熟悉的对话体验基础上，项目加入了角色卡、角色陪伴、对话历史导入和多模型接入等改版功能。

## 界面截图

以下截图取自 DeepRechat 二次开发版本的线上真实界面，使用空白演示账号拍摄，不含个人对话内容。

### 聊天工作台

![聊天工作台](docs/screenshots/chat-home.png)

### 角色发现

![角色发现](docs/screenshots/role-discovery.png)

### 历史中心

![历史中心](docs/screenshots/history-center.png)

### 深度思考与联网搜索

下面的实拍图展示了二次开发版本中的深度思考过程、联网搜索结果、新闻汇总和引用来源面板。

![深度思考与联网搜索](docs/screenshots/web-search-thinking.png)

![新闻汇总](docs/screenshots/news-summary.png)

![引用来源面板](docs/screenshots/citation-sources-panel.png)

## 功能

- 流式 AI 对话，支持编辑、重新生成、停止生成和消息分支。
- 创建和管理角色卡，开启角色故事对话。
- 导入 DeepSeek 导出的聊天归档，并从原对话继续交流。
- 通过 DeepSeek API 或 OpenAI 兼容接口连接模型。
- 按模型线路支持图片和文本附件。
- 账户、对话历史、额度和用量管理。

## 本地运行

需要 Node.js 24 或更新版本。

```sh
npm ci
npm run dev
```

打开 <http://127.0.0.1:4173/>。默认使用模拟回复和本地数据，不需要 API 密钥。

```sh
npm test
npm run build
npm start
```

## 模型配置

个人用户可在应用设置中接入自己的模型密钥。服务端配置使用 `.env` 文件，变量模板见 `.env.example`。真实密钥、数据库凭据和生产环境文件不应提交到 GitHub。

默认数据保存在 `.data/`，该目录已加入 Git 忽略列表。生产部署需自行配置 HTTPS、备份、数据库访问控制和服务端密钥。

## 历史导入

应用支持导入 DeepSeek 提供的聊天历史归档。`public/example-deepseek-v3.zip` 是用于开发验证的合成示例。

## 项目来源与许可证

本项目的交互参考和部分归档能力来自 DeepSeek 官方公开的 Chat Demo，并在此基础上进行二次开发和改版。相关来源如下。

- DeepSeek Chat Demo 在线页面：<https://cdn.deepseek.com/chat-demo>
- DeepSeek Chat Demo 公开源码：<https://github.com/deepseek-ai/chat-demo>

项目主体采用 MIT 许可证，见 [LICENSE](LICENSE)。`shared/archive/` 中复用的 DeepSeek Chat Demo 归档代码保留其原有 MIT 许可证与版权说明，见 [LICENSE-deepseek-demo](LICENSE-deepseek-demo) 和 [shared/archive/LICENSE](shared/archive/LICENSE)。
