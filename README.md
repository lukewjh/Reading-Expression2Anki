# Reading Expression to Anki

一个原生 Manifest V3 浏览器扩展：从任意网页选中文本，通过 AI 分析当前语境中的含义和句法后，经本机 AnkiConnect 添加到 Anki。

## V1 功能

- 在网页中选中文本后，通过右键菜单“添加到 Anki”打开侧边栏。
- 自动填入 `expression`，并尽可能提取选区所在完整句子。
- 自动判断 `vocabulary` / `chunk`，允许手动修改。
- 使用 MiniMax 根据 `expression + sentence` 生成当前语境中的英英解释和中文解释。
- 可选识别值得注意的 IELTS 常见结构，并生成一到两句简单英文语法说明。
- 从本机 Anki 动态读取卡组和笔记类型，并记住上次选择。
- 添加前检查相同 `expression`；显示已有词性、释义和原句后允许取消或继续添加。
- 可选调用 MiniMax Speech 2.8 生成英文句子 MP3，试听确认后随卡片保存到 Anki 媒体库。
- 默认在卡片和可选音频保存完成后立即同步 AnkiWeb；可关闭自动同步，失败时可手动重试。
- 侧边栏按“配置、输入、制卡”组织；配置完整时 01 模块默认收起，缺少 MiniMax API 密钥、Anki 未连接或配置无效时默认展开，也可随时手动切换。
- 生成内容期间显示十分之一秒精度的临时计时器；生成成功、失败或输入变化后自动隐藏。

## 前置条件

1. 安装并运行 Anki Desktop。
2. 安装 AnkiConnect（AnkiWeb 编号 `2055492159`）。
3. 创建一个专用笔记类型（名称不限；扩展会按字段自动识别），字段名必须精确为：

   ```text
   expression
   expression_type
   part_of_speech
   sentence
   sentence_audio
   meaning_en
   meaning_zh
   ielts_structure
   grammar_note_en
   ```

## 在 Chrome 中安装

1. 打开 `chrome://extensions`。
2. 开启右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择本项目根目录。
5. 保持 Anki 运行。首次连接时，Anki 可能弹出权限确认，请选择允许。

Edge 的安装步骤相同，对应页面为 `edge://extensions`。

## 使用

1. 在任意普通网页中选中一个单词或 chunk。
2. 右键选择“添加到 Anki”。
3. 在“配置”中选择卡组和笔记类型、确认同步选项，并填写 MiniMax API Key。
4. 在“输入”中确认 expression、vocabulary/chunk 类型和原句。
5. 在“制卡”中点击“生成内容”。
6. 生成成功后，确认或编辑展开的词性、双语语境释义、IELTS 结构和英文语法说明。
7. 保持“添加后自动同步 AnkiWeb”开启，然后点击“添加到 Anki”。扩展会在本地添加成功后立即同步。

自动同步失败不会撤销或重复添加卡片：卡片仍安全保存在本地 Anki，可点击“重新同步 AnkiWeb”。手机端仍需执行同步，才能下载 AnkiWeb 上的新卡片。

如果刚刚新增字段、修改笔记类型或卡片模板，Anki 可能要求先做一次完整同步。此时需要在电脑端 Anki 手动点击同步，并谨慎选择保留电脑端或 AnkiWeb 端；扩展不会自动替你选择可能覆盖数据的同步方向。完整同步完成后，后续自动同步会恢复正常。

## Sentence audio

1. 在侧边栏中启用 `Sentence audio`。
2. 输入自己的 MiniMax API Key。密钥只应在扩展界面中填写，不要提交到仓库。
3. 选择 HD/Turbo 模型、英文音色和语速。
4. 点击“生成试听”；更换参数后可以重新生成。
5. 点击“添加到 Anki”时，扩展会通过 AnkiConnect `storeMediaFile` 保存 MP3，并把
   `[sound:reading_sentence_<hash>.mp3]` 写入 `sentence_audio`。

默认首次不开启音频。启用后，`sentence` 会发送给 MiniMax。若生成失败，卡片不会被静默添加；可以修复设置后重试，或明确关闭音频再添加纯文本卡片。

如果勾选“保存在本机扩展存储中”，API Key 会保存在 `chrome.storage.local`。这适合个人自用的未打包扩展，但浏览器扩展存储不是安全密钥保险库；公开发布时应改用后端或临时凭证。

## AI 语境分析

扩展只向 MiniMax 发送 `expression` 和 `sentence`，并要求模型返回固定 JSON：`expression_type`、`part_of_speech`、`meaning_en`、`meaning_zh`、`ielts_structure` 和 `grammar_note_en`。释义只针对当前句中的用法，不罗列其他词义。

`ielts_structure` 只在句中确实存在值得记录的雅思常见结构时填写，否则为空。所有 AI 结果在写入 Anki 前均可人工修改；分析失败时保留现有表单内容。

浏览器内部页面、扩展商店和部分受保护的 PDF 查看器不允许脚本读取上下文。在这些页面中，扩展仍会尽量使用浏览器右键菜单提供的选中文字，原句可以手动补充。

## 本地检查

项目不需要安装依赖。需要 Node.js 18 或更新版本：

```powershell
npm test
npm run check
```

## 数据与网络

- 卡片数据仅发送到本机 `http://127.0.0.1:8765` 的 AnkiConnect。
- 进行 AI 语境分析时，`expression` 和 `sentence` 会发送到 `https://api.minimaxi.com`。
- 启用句子音频后，`sentence` 会发送到 `https://api.minimaxi.com`。
- 扩展不会把卡片上传到自建服务器，也不需要登录。

## 批量模式（0.10.0）

在顶部切换“普通模式 / 批量模式”。两种模式共用配置中的 MiniMax 密钥、卡组、笔记类型和“添加后自动同步 AnkiWeb”选项。

粘贴严格 JSON 数组（键和字符串都使用双引号），例如：

```json
[
  {"content": "resilient", "type": "vocab", "sample": "Children can be remarkably resilient."},
  {"content": "The more ..., the more ...", "type": "chunk", "sample": "The more you practise, the more confident you become."}
]
```

- content 是学习内容，sample 是完整例句；type 使用 vocab 或 chunk，句型归入 chunk。vocab 写入 Anki 时转换成 vocabulary，也接受 vocabulary 输入。保留用户指定的分类，可在检查区域修改。
- 点击“解析并追加到列表”；格式或字段有误时指出具体条目，整批修正后再解析。成功后清空输入框，已有条目保留。
- 新条目的默认音频设置继承普通模式当前设置，可调整启用状态、模型、音色和语速。仅影响之后解析的条目；每行可独立开关音频和选择音色。
- 连续点击多行“生成”可并行分析；每行显示真实耗时和当前阶段，完成后保留用时。启用音频的行会先完成文本，再生成 MP3；此时尚未写入 Anki。
- “检查”展开全部可编辑文本字段和已生成音频的试听。修改学习内容或例句后须重新生成；修改音色后须重新生成音频。音频失败时保留文本，可单独重试音频或明确关闭音频后导入。
- 点击每行“导入 Anki”时，按照点击顺序检查重复并写入。重复项显示已有卡片的词性、释义和例句，必须明确选择“仍然添加”才允许重复。
- 导入使用点击时选定的卡组、笔记类型和同步选项。音频先经 storeMediaFile 保存，返回的文件名以 Anki sound 标记写入 sentence_audio；随后 addNote 返回笔记 ID 才算导入成功。已导入行禁止再次添加。
- 同步失败单独提示并支持重试；重试只同步，不再次制卡。要求完整同步时仍需在 Anki Desktop 手动决定方向。手机端需要自行同步。
- 切换模式保留当前列表。批量草稿和生成音频仅保存在当前侧栏内存中，关闭或刷新侧栏会清空；建议本次收集完成后再关闭。生成会向 MiniMax 发送本行学习内容和例句，启用音频还会发送例句用于 TTS。音频不会在生成阶段写入 Anki 媒体库。

### 批量模式浏览器回归测试

`npm run check` 和 `npm test` 仍不需要额外依赖。另有 `npm run test:browser`，需要环境已提供 Playwright 和 Chromium 浏览器：可通过 `PLAYWRIGHT_MODULE` 指定 Playwright 模块绝对路径，通过 `BROWSER_EXECUTABLE` 指定 Chrome/Edge 可执行文件。测试使用独立的无头浏览器上下文，模拟全部 MiniMax、AnkiConnect 和扩展存储接口，不会访问真实密钥、付费接口或 Anki 收藏。可选设置 `BATCH_SCREENSHOT_DIR` 保存 360px 窄侧栏截图。
